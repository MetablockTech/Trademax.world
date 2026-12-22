import { create } from 'zustand';

import { brokerApi } from '@/api/broker.api';
import type { NormalisedError } from '@/types/api';
import type {
  Broker,
  BrokerConnection,
  BrokerFunds,
  BrokerGate,
  BrokerVerifyResult,
  ConnectBrokerRequest,
} from '@/types/broker';
import { isUsableConnection } from '@/types/broker';
import { isNormalisedError, normaliseError } from '@/utils/errors';
import { logger } from '@/utils/logger';

/**
 * The broker catalogue and the trader's linked accounts (`/api/broker`).
 *
 * ── NO CREDENTIAL EVER LANDS HERE (§ secrets) ─────────────────────────
 * `connect()` takes the MT login, master password and server name as an
 * ARGUMENT, hands them to the api layer and lets them fall out of scope
 * when the call returns. They are never assigned to state, never returned
 * to a caller, never written to a cache. A zustand store is the one object
 * in this app that dev tools enumerate, error reporters snapshot and a
 * future persist middleware would write to disk — so the trading password
 * must not be reachable from it, even transiently.
 *
 * What IS stored is what the server already considers safe to show: the
 * masked token, the broker's own display name, the connection status.
 *
 * ── AN EMPTY BROKER LIST IS NOT ONE SITUATION (§ gates) ───────────────
 * Four different server answers all end with nothing on screen, and a
 * trader can only act on one of them:
 *
 *   module_disabled   every /api/broker route 404s because the server has
 *                     the module switched off — indistinguishable from a
 *                     wrong URL unless it is named
 *   access_denied     403 BROKER_ACCESS_DENIED: the account exists and is
 *                     fine, the Broker Terminal just is not enabled for it
 *   not_allowlisted   200 with zero rows: entitled, but an admin has not
 *                     allowlisted any broker yet
 *   unavailable       an ordinary network/server failure — retry helps
 *
 * `gate` is that distinction, resolved once here so no screen has to read
 * an error code, and BROKER_GATE_MESSAGES is the sentence for each.
 *
 * ── THE PRESERVATION RULE (see positionsStore) ────────────────────────
 * A failed fetch records the failure and degrades the labels. It does not
 * write an empty array over a list the trader is looking at.
 * ──────────────────────────────────────────────────────────────────────
 *
 * NOTE for sign-out: nothing in the app calls any store's `reset()` today
 * (`authStore.logout()` clears the vault and the caches only). This store
 * holds no secret, but it does hold the previous trader's broker account
 * names, so `useBrokerStore.getState().reset()` should be wired into
 * logout alongside the other stores when that gap is closed.
 */
interface BrokerState {
  /** The catalogue, already filtered by the server to this client's allowlist. */
  brokers: Broker[];
  /** Linked accounts, default first, then most recently touched. */
  connections: BrokerConnection[];
  /** Broker code -> last confirmed funds. Never blanked by a failure. */
  fundsByBroker: Record<string, BrokerFunds>;
  /** Why the catalogue is unusable, or 'ok'. See the header. */
  gate: BrokerGate;
  /** First load only — a refetch over existing rows must not flash a spinner. */
  loading: boolean;
  refreshing: boolean;
  /** A connect POST is in flight. Whole-form submit state. */
  connecting: boolean;
  /** Broker codes with an in-flight disconnect/verify/default, so rows disable. */
  pendingBrokers: Set<string>;
  error: NormalisedError | null;
  /**
   * When the last load FINISHED, success or failure (epoch ms), 0 before the
   * first. The order ticket refetches past a minute, the same TTL the web
   * order form uses: a Dhan token expires DAILY, and a ticket reading a list
   * from this morning would offer a route every order then refuses. A failed
   * load counts too — as on the web — or a trader without the Broker
   * Terminal would send two refused requests every time a ticket opened.
   */
  fetchedAt: number;
  /**
   * `CODE|SYMBOL` pairs a broker has CONFIRMED it quotes. Positives only — an
   * empty answer can also mean the broker was briefly unreachable, and
   * remembering that would lock the trader out of their own broker for the
   * session. Which symbols an account lists is a fact about THAT account, so
   * this is cleared with the session (see sessionReset).
   */
  listedSymbols: Record<string, true>;

  load: (options?: { refresh?: boolean }) => Promise<void>;
  markSymbolListed: (broker: string, symbol: string) => void;
  connect: (req: ConnectBrokerRequest) => Promise<BrokerConnection>;
  disconnect: (broker: string) => Promise<void>;
  verify: (broker: string) => Promise<BrokerVerifyResult | null>;
  setDefault: (broker: string) => Promise<void>;
  loadFunds: (broker?: string) => Promise<void>;
  clearError: () => void;
  reset: () => void;
}

/** Copied rather than shared — same as positionsStore and ordersStore. */
const withoutPending = (pending: Set<string>, code: string): Set<string> => {
  const next = new Set(pending);
  next.delete(code);
  return next;
};

/**
 * Which refusal this was.
 *
 * Branching on `code` and `kind`, never on `message`: `normaliseError`
 * replaces any server message over 180 characters with a neutral fallback,
 * so the text is not a reliable signal. The 404 test is deliberately last —
 * only the module flag can 404 a route that is otherwise always mounted.
 */
const gateForError = (error: NormalisedError): BrokerGate => {
  if (error.code === 'BROKER_ACCESS_DENIED') return 'access_denied';
  if (error.kind === 'forbidden') return 'access_denied';
  if (error.kind === 'not_found') return 'module_disabled';
  return 'unavailable';
};

/**
 * An empty catalogue after a SUCCESSFUL fetch is the allowlist case.
 *
 * GET /brokers filters the registry per client and keeps already-connected
 * brokers in the list regardless, so zero rows means an admin has enabled
 * nothing — not that the platform supports no brokers.
 */
const gateForCatalogue = (brokers: Broker[]): BrokerGate =>
  brokers.length === 0 ? 'not_allowlisted' : 'ok';

/**
 * The sentence for each gate.
 *
 * These are deliberately different from one another: a trader who is not
 * entitled needs to contact support, a trader whose server has the module
 * off needs someone else to change a flag, and a trader with an empty
 * allowlist needs to ask which brokers they may use. Rendering the same
 * "no brokers available" for all three sends everyone to the wrong place.
 */
export const BROKER_GATE_MESSAGES: Record<BrokerGate, string> = {
  ok: '',
  module_disabled:
    'Broker connections are switched off on this server right now. There is nothing wrong with your account — ask support to enable the broker module.',
  access_denied:
    'Your account is not enabled for broker connections yet. Contact support to request access to the Broker Terminal.',
  not_allowlisted:
    'No brokers have been enabled for your account yet. Ask support which brokers you can connect, and they will be added here.',
  unavailable:
    'The broker list could not be loaded. Check your connection and try again.',
};

export const useBrokerStore = create<BrokerState>((set, get) => ({
  brokers: [],
  connections: [],
  fundsByBroker: {},
  gate: 'ok',
  loading: false,
  refreshing: false,
  connecting: false,
  pendingBrokers: new Set(),
  error: null,
  fetchedAt: 0,
  listedSymbols: {},

  async load(options = {}) {
    set(options.refresh ? { refreshing: true } : { loading: get().brokers.length === 0 });

    try {
      const [brokers, connections] = await Promise.all([
        brokerApi.listBrokers(),
        // Connections are secondary to the catalogue: the catalogue is what
        // resolves the gate, and a hiccup on this one call must not decide
        // that the trader has no linked accounts. `null` means "unknown",
        // which is not the same as "none" — see the set() below.
        brokerApi.listConnections().catch(() => null),
      ]);

      set({
        brokers,
        ...(connections ? { connections } : {}),
        gate: gateForCatalogue(brokers),
        loading: false,
        refreshing: false,
        error: null,
        fetchedAt: Date.now(),
      });
    } catch (error) {
      const normalised = isNormalisedError(error) ? error : normaliseError(error, 'broker.load');
      logger.warn('[broker] catalogue fetch failed — keeping last known list', normalised.kind);
      // THE PRESERVATION BRANCH. `brokers` and `connections` are absent from
      // this set() on purpose: whatever is on screen stays on screen, and
      // only the labels and the gate change.
      set({
        loading: false,
        refreshing: false,
        gate: gateForError(normalised),
        error: normalised,
        fetchedAt: Date.now(),
      });
    }
  },

  /**
   * Links a broker account.
   *
   * Submit-shaped, so it follows `ordersStore.place` rather than the
   * swallow-and-store pattern: the error is recorded AND rethrown, because
   * the connect form has to stay open with the trader's login still in it.
   * A form that silently closes on a rejected password is worse than one
   * that says why.
   *
   * `req` — which carries the master password — is passed straight through
   * and never assigned to state. On success the connections list is
   * REFETCHED rather than appended to, because the server may have just
   * promoted this connection to default all by itself (the first usable
   * connection always becomes the default).
   */
  async connect(req) {
    set({ connecting: true, error: null });
    try {
      const connection = await brokerApi.connect(req);
      const connections = await brokerApi.listConnections().catch(() => get().connections);
      set({ connections, gate: 'ok' });
      return connection;
    } catch (error) {
      const normalised = isNormalisedError(error) ? error : normaliseError(error, 'broker.connect');
      set({ error: normalised });
      throw normalised;
    } finally {
      set({ connecting: false });
    }
  },

  /**
   * Unlinks a broker.
   *
   * Refetches for the same reason connect does: disconnecting the default
   * promotes another connection server-side, without being asked.
   */
  async disconnect(broker) {
    const code = broker.toUpperCase();
    set((state) => ({ pendingBrokers: new Set(state.pendingBrokers).add(code), error: null }));
    try {
      await brokerApi.disconnect(code);
      const connections = await brokerApi.listConnections();
      set({ connections });
    } catch (error) {
      const normalised = isNormalisedError(error)
        ? error
        : normaliseError(error, 'broker.disconnect');
      set({ error: normalised });
    } finally {
      set((state) => ({ pendingBrokers: withoutPending(state.pendingBrokers, code) }));
    }
  },

  /**
   * Re-checks a stored credential against the broker.
   *
   * `valid: false` is a SUCCESSFUL call with a reason attached — it is
   * returned, not thrown into `error`. Only a transport failure is an error.
   * The connections list is refetched either way because verify writes the
   * new status server-side.
   */
  async verify(broker) {
    const code = broker.toUpperCase();
    set((state) => ({ pendingBrokers: new Set(state.pendingBrokers).add(code), error: null }));
    try {
      const result = await brokerApi.verify(code);
      const connections = await brokerApi.listConnections().catch(() => get().connections);
      set({ connections });
      return result;
    } catch (error) {
      const normalised = isNormalisedError(error) ? error : normaliseError(error, 'broker.verify');
      set({ error: normalised });
      return null;
    } finally {
      set((state) => ({ pendingBrokers: withoutPending(state.pendingBrokers, code) }));
    }
  },

  /** Makes this the account every unqualified broker call runs against. */
  async setDefault(broker) {
    const code = broker.toUpperCase();
    set((state) => ({ pendingBrokers: new Set(state.pendingBrokers).add(code), error: null }));
    try {
      await brokerApi.setDefault(code);
      // Exactly one row may be default, and the server flips the old one as
      // part of the same write — so the whole list is retaken rather than
      // this one row merged in.
      const connections = await brokerApi.listConnections();
      set({ connections });
    } catch (error) {
      const normalised = isNormalisedError(error)
        ? error
        : normaliseError(error, 'broker.setDefault');
      set({ error: normalised });
    } finally {
      set((state) => ({ pendingBrokers: withoutPending(state.pendingBrokers, code) }));
    }
  },

  /**
   * The linked account's balance and margin.
   *
   * Omitting `broker` asks the server for the default connection. A failure
   * here is NOT written to `error`: funds are decoration on an accounts
   * screen, and a broker whose funds endpoint is briefly unhappy must not
   * paint an error banner over a list of perfectly healthy connections.
   */
  async loadFunds(broker) {
    try {
      const funds = await brokerApi.funds(broker);
      if (!funds.broker) return;
      set((state) => ({ fundsByBroker: { ...state.fundsByBroker, [funds.broker]: funds } }));
    } catch (error) {
      const normalised = isNormalisedError(error) ? error : normaliseError(error, 'broker.loadFunds');
      logger.warn('[broker] funds fetch failed — keeping last known figures', normalised.kind);
    }
  },

  markSymbolListed(broker, symbol) {
    const key = `${broker.toUpperCase()}|${symbol.toUpperCase()}`;
    if (get().listedSymbols[key]) return;
    set((state) => ({ listedSymbols: { ...state.listedSymbols, [key]: true } }));
  },

  clearError() {
    set({ error: null });
  },

  /** Sign-out only. See the note in the header about this not being wired yet. */
  reset() {
    set({
      brokers: [],
      connections: [],
      fundsByBroker: {},
      gate: 'ok',
      loading: false,
      refreshing: false,
      connecting: false,
      pendingBrokers: new Set(),
      error: null,
      fetchedAt: 0,
      listedSymbols: {},
    });
  },
}));

// ── Selectors ────────────────────────────────────────────────────────
//
// A selector that BUILDS a value — filter, map, an object literal, a Set —
// returns a new reference every call. zustand v5 compares snapshots by
// identity and takes no equalityFn, so passing one straight to useStore()
// re-renders forever and the screen never paints at all. The ones marked
// DERIVED must be wrapped at the call site:
//     useBrokerStore(useShallow(selectUsableConnections))
// The plain ones return a field, a primitive or an existing object
// reference and are safe as they are.

export const selectBrokers = (s: BrokerState): Broker[] => s.brokers;
export const selectConnections = (s: BrokerState): BrokerConnection[] => s.connections;
export const selectBrokerGate = (s: BrokerState): BrokerGate => s.gate;
export const selectBrokerLoading = (s: BrokerState): boolean => s.loading;
export const selectBrokerRefreshing = (s: BrokerState): boolean => s.refreshing;
export const selectBrokerConnecting = (s: BrokerState): boolean => s.connecting;
export const selectBrokerError = (s: BrokerState): NormalisedError | null => s.error;

/**
 * The sentence to show when `gate` is not 'ok'.
 *
 * The server's own wording wins for the access gate — it is written for a
 * trader ('The Broker Terminal is not enabled for your account. Contact
 * support if you need access.') and may be customised per deployment. Every
 * other gate uses ours, because the server's text for those is either
 * 'Not found' or nothing at all.
 */
export const selectBrokerGateMessage = (s: BrokerState): string => {
  if (s.gate === 'ok') return '';
  // The server's own sentence wins wherever it has one, not only for
  // access_denied. 'unavailable' is the catch-all bucket, and its canned text
  // ("Check your connection and try again") is wrong for most of what lands
  // there: a 429 already says how long the limit lasts, and a 5xx may name
  // what broke. Telling someone to check a connection that is fine sends them
  // to restart their router over a rate limit.
  if (s.error?.message) return s.error.message;
  return BROKER_GATE_MESSAGES[s.gate];
};

/** The connection every unqualified broker call runs against, if any. */
export const selectDefaultConnection = (s: BrokerState): BrokerConnection | null =>
  s.connections.find((c) => c.isDefault) ?? null;

/** DERIVED — wrap in useShallow. Linked accounts that can actually be traded. */
export const selectUsableConnections = (s: BrokerState): BrokerConnection[] =>
  s.connections.filter(isUsableConnection);

/** DERIVED — wrap in useShallow. Linked accounts that need reconnecting. */
export const selectBrokenConnections = (s: BrokerState): BrokerConnection[] =>
  s.connections.filter((c) => !isUsableConnection(c));

/**
 * DERIVED — wrap in useShallow.
 *
 * The "Connect to:" list: catalogue entries the trader has not linked yet.
 * An already-connected broker stays in the catalogue (the server keeps it
 * there even if the allowlist later drops it), so it must be filtered out
 * here or it appears in both halves of the screen.
 */
export const selectConnectableBrokers = (s: BrokerState): Broker[] => {
  const linked = new Set(s.connections.map((c) => c.broker));
  return s.brokers.filter((b) => !linked.has(b.code));
};

export const selectConnectionFor =
  (broker: string) =>
  (s: BrokerState): BrokerConnection | null => {
    const code = broker.toUpperCase();
    return s.connections.find((c) => c.broker === code) ?? null;
  };

export const selectBrokerByCode =
  (broker: string) =>
  (s: BrokerState): Broker | null => {
    const code = broker.toUpperCase();
    return s.brokers.find((b) => b.code === code) ?? null;
  };

export const selectFundsFor =
  (broker: string) =>
  (s: BrokerState): BrokerFunds | null =>
    s.fundsByBroker[broker.toUpperCase()] ?? null;

export const selectIsBrokerPending =
  (broker: string) =>
  (s: BrokerState): boolean =>
    s.pendingBrokers.has(broker.toUpperCase());

/**
 * DERIVED — wrap in useShallow, and memoise the factory call so the
 * selector identity is stable too.
 *
 * Groups the picker the way the web client does. `markets` comes straight
 * from the catalogue, so a broker registered server-side lands in the right
 * bucket with no change here; anything unrecognised falls to 'OTHER' rather
 * than disappearing.
 */
export const selectBrokersInMarket =
  (market: string) =>
  (s: BrokerState): Broker[] => {
    const key = market.toUpperCase();
    if (key === 'OTHER') return s.brokers.filter((b) => b.markets.length === 0);
    return s.brokers.filter((b) => b.markets.some((m) => m.toUpperCase() === key));
  };

/** DERIVED — wrap in useShallow. Every market present in the catalogue. */
export const selectBrokerMarkets = (s: BrokerState): string[] => {
  const seen = new Set<string>();
  for (const broker of s.brokers) {
    if (broker.markets.length === 0) seen.add('OTHER');
    for (const market of broker.markets) seen.add(market.toUpperCase());
  }
  return Array.from(seen);
};
