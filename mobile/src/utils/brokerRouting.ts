import type { Broker, BrokerConnection, BrokerConnectionStatus } from '@/types/broker';
import { isUsableConnection } from '@/types/broker';
import type { Instrument } from '@/types/market';

/**
 * Where an order from the ticket may go: the platform wallet, or one of the
 * trader's own connected brokers.
 *
 * ── THE SERVER IS THE REFERENCE ───────────────────────────────────────
 * Where a rule is also enforced by the server it is transcribed from the
 * server, and a test runs both copies against the same inputs to prove they
 * still agree.
 *
 * The form decides what to OFFER; the server decides what it ACCEPTS. A
 * disagreement shows a trader a route the API refuses three seconds later,
 * in the server's words, after they have committed to the trade.
 * ──────────────────────────────────────────────────────────────────────
 */

/** marketClassifier.service.js:48 */
const INDIAN_EXCHANGES = new Set([
  'NSE', 'BSE', 'NFO', 'BFO', 'MCX', 'NCDEX', 'CDS', 'BCD',
]);

/**
 * The practice tiers — orderController.js `DEMO_ACCOUNT_TYPES = [DEMO, VIRTUAL]`.
 *
 * Used ONLY to word things: the platform option reads "Demo balance", and a
 * broker order from a practice account says in so many words that it is not
 * practice money. It does NOT decide whether a broker can be picked.
 *
 * ── THE BROKER ACCOUNT DOES NOT DEPEND ON THE PLATFORM ACCOUNT ─────────
 * The owner's rule (2026-09-28): whatever account is selected, the broker
 * route is neither blocked by it nor tied to it. The server agrees — it no
 * longer refuses a broker order from a demo account — because the demo
 * balance never funds that order: no margin is locked and no platform
 * position is written. The trader's own broker account pays for it.
 *
 * The web order form still disables brokers on a practice account. That is
 * the one place this module knowingly differs from it.
 */
const DEMO_ACCOUNT_TYPES = new Set(['DEMO', 'VIRTUAL']);

export const isDemoAccount = (accountType: string | null | undefined): boolean =>
  DEMO_ACCOUNT_TYPES.has(String(accountType ?? '').toUpperCase());

/**
 * marketClassifier.service.js:36.
 *
 * Crypto is in this set — it was added when a trader with Binance connected
 * could not pick it for a BTCUSD order on a platform that lists BTCUSD.
 */
const BROKER_ELIGIBLE_MARKETS = new Set(['INDIAN', 'FOREX', 'CRYPTO']);

/**
 * The coarse market tag, exactly as `classifyMarket` computes it: an Indian
 * EXCHANGE wins over the category, then the category decides.
 */
export const classifyMarket = (instrument: Instrument | null | undefined): string | null => {
  if (!instrument) return null;
  const exchange = String(instrument.exchange ?? '').toUpperCase();
  if (exchange && INDIAN_EXCHANGES.has(exchange)) return 'INDIAN';
  const category = String(instrument.category ?? '').toUpperCase();
  return category || null;
};

/** Can a broker route be asked for at all, for this market? */
export const isBrokerEligible = (market: string | null): boolean =>
  !!market && BROKER_ELIGIBLE_MARKETS.has(market);

/**
 * Has this connection's token run out?
 *
 * The status alone is not the answer: brokerConnection.service `_assertUsable`
 * ALSO refuses a row whose `expiresAt` has passed, and the status stays
 * ACTIVE until something re-verifies it. Dhan tokens expire daily, so an
 * ACTIVE-but-expired row is the ordinary state of a connection each morning.
 * Null means "never expires" (every MT connection), never "expired".
 */
export const isExpired = (connection: BrokerConnection, now: number): boolean => {
  if (!connection.expiresAt) return false;
  const at = Date.parse(connection.expiresAt);
  return Number.isFinite(at) && at <= now;
};

/** Exactly the server's `_assertUsable`: a usable status AND a live token. */
export const canTakeOrders = (connection: BrokerConnection, now: number): boolean =>
  isUsableConnection(connection) && !isExpired(connection, now);

/** One broker an order for this instrument could go to. */
export interface BrokerRoute {
  /** Registry code — the `broker` put in the order payload. */
  broker: string;
  /** Display name from the catalogue. */
  name: string;
  /** The broker's own site — where its logo is fetched from. */
  website: string | null;
  /** Which account at that broker: the trader's label, else the broker's user name. */
  account: string | null;
  /** Whether the broker can answer "do you list this symbol?". */
  quotable: boolean;
  /** Whether a stop loss or target can be attached to an order sent there. */
  protectiveStops: boolean;
  isDefault: boolean;
}

/** A connection that serves this market but cannot take an order right now. */
export interface StaleBroker {
  broker: string;
  name: string;
  status: BrokerConnectionStatus;
}

export interface BrokerRouting {
  /** The instrument's market, as the server classifies it. */
  market: string | null;
  /** Connections that can take this order, the default first. */
  routes: BrokerRoute[];
  /**
   * Set only when there is NO route: the connection for this market that
   * needs reconnecting. "You have no broker for this market" is a setup task;
   * "your Dhan token expired" is a thirty-second fix, and it must not look
   * like the first.
   */
  stale: StaleBroker | null;
}

/**
 * The brokers an order for this instrument could go to.
 *
 * A connection becomes a route when the broker module is open to this user,
 * the market is broker-eligible, the connection can take orders (usable
 * status, unexpired token), and its broker DECLARES this market — the rule
 * that stops BTCUSD being offered to Dhan, which has no crypto segment.
 *
 * A connection whose broker is missing from the catalogue is skipped: with no
 * name, no markets and no capabilities, nothing can vouch for the route.
 *
 * Default first, then the order the API returned — this is the order the
 * dropdown shows.
 */
export const brokerRoutingFor = (params: {
  instrument: Instrument | null | undefined;
  brokers: readonly Broker[];
  connections: readonly BrokerConnection[];
  gateOk: boolean;
  now?: number;
}): BrokerRouting => {
  const { instrument, brokers, connections, gateOk } = params;
  const now = params.now ?? Date.now();
  const market = classifyMarket(instrument);
  if (!gateOk || !isBrokerEligible(market)) return { market, routes: [], stale: null };

  const byCode = new Map(brokers.map((b) => [b.code.toUpperCase(), b]));
  /** The catalogue entry, when that broker executes on this market. */
  const serving = (connection: BrokerConnection): Broker | null => {
    const broker = byCode.get(connection.broker.toUpperCase());
    return broker && broker.markets.some((m) => String(m).toUpperCase() === market)
      ? broker
      : null;
  };

  const routes: BrokerRoute[] = [];
  for (const connection of connections) {
    if (!canTakeOrders(connection, now)) continue;
    const broker = serving(connection);
    if (!broker) continue;
    routes.push({
      broker: broker.code,
      name: broker.name || broker.code,
      website: broker.website,
      account: connection.label || connection.brokerUserName || null,
      quotable: broker.capabilities.quotes === true,
      protectiveStops: broker.capabilities.protectiveStops === true,
      isDefault: connection.isDefault,
    });
  }
  // A stable sort, so the API's own order survives among the non-defaults.
  routes.sort((a, b) => Number(b.isDefault) - Number(a.isDefault));

  let stale: StaleBroker | null = null;
  if (routes.length === 0) {
    // DISCONNECTED is left out on purpose. The server keeps a disconnected
    // row for its audit trail, but the trader removed it themselves — telling
    // them on every ticket that it "needs reconnecting" would be nagging
    // them to undo a decision.
    const dead = connections.filter(
      (c) => c.status !== 'DISCONNECTED' && !canTakeOrders(c, now) && serving(c) !== null,
    );
    const pick = dead.find((c) => c.isDefault) ?? dead[0];
    const broker = pick ? serving(pick) : null;
    if (pick && broker) {
      stale = {
        broker: broker.code,
        name: broker.name || broker.code,
        // An ACTIVE row past its expiry IS an expired token; saying so is
        // what tells the trader the fix is a new token, not a support ticket.
        status: isExpired(pick, now) ? 'EXPIRED' : pick.status,
      };
    }
  }

  return { market, routes, stale };
};

/**
 * The `symbols` query for the broker's quote check.
 *
 * Only Indian exchange codes exist in the API's exchange enum, so an Indian
 * instrument is asked for as `RELIANCE:NSE` and anything else bare.
 */
export const symbolQuery = (instrument: Instrument, market: string | null): string =>
  market === 'INDIAN' && instrument.exchange
    ? `${instrument.symbol}:${instrument.exchange}`
    : instrument.symbol;

/**
 * Whether the chosen broker lists this symbol.
 *
 *   idle      nothing to check
 *   checking  asked, no answer yet
 *   ok        the broker quoted it
 *   missing   the broker answered and it was not there
 *   unknown   the broker cannot be asked, or the question failed
 *
 * `unknown` stays selectable on purpose: failing to check is not evidence
 * the symbol is missing. The order then fills or the broker refuses it — it
 * is never quietly turned into a platform trade.
 */
export type SymbolAtBroker = 'idle' | 'checking' | 'ok' | 'missing' | 'unknown';

/**
 * OrderForm.jsx `brokerSelectable`, minus its demo clause — see the note on
 * DEMO_ACCOUNT_TYPES for why the account type no longer matters here.
 */
export const isBrokerSelectable = (
  route: BrokerRoute | null,
  symbolAtBroker: SymbolAtBroker,
): boolean =>
  !!route && symbolAtBroker !== 'missing' && symbolAtBroker !== 'checking';

/**
 * The text after the broker's name in the dropdown — OrderForm.jsx's `note`.
 *
 * The symbol check only ever describes the CURRENT broker, so only that one
 * can report "not listed". The others stay choosable; picking one is how
 * you find out.
 */
export const brokerOptionNote = (params: {
  route: BrokerRoute;
  isCurrent: boolean;
  symbolAtBroker: SymbolAtBroker;
  symbol: string;
}): string => {
  const { route, isCurrent, symbolAtBroker, symbol } = params;
  if (!isCurrent) return route.account || 'Your own account';
  if (symbolAtBroker === 'checking') return 'Checking symbol…';
  if (symbolAtBroker === 'missing') return `No ${symbol} here`;
  return route.account || 'Your own account';
};

/**
 * Why no broker is listed for this order, when the trader HAS one connected.
 *
 * The web shows nothing in this case. The app says one line instead, because
 * a destination control that disappears for some symbols and not others
 * reads as a bug — that report came in when a practice account hid it.
 *
 * Null when there is nothing to explain: a broker IS listed, the connection
 * only needs reconnecting (the reconnect box says so), or the trader has no
 * usable connection at all and the Brokers screen is where that belongs.
 */
export const noBrokerReason = (params: {
  instrument: Instrument | null | undefined;
  brokers: readonly Broker[];
  connections: readonly BrokerConnection[];
  gateOk: boolean;
  routing: BrokerRouting;
  now?: number;
}): string | null => {
  const { instrument, brokers, connections, gateOk, routing } = params;
  const now = params.now ?? Date.now();
  if (routing.routes.length > 0 || routing.stale) return null;

  const live = connections.filter((c) => canTakeOrders(c, now));
  if (live.length === 0) return null;

  if (!gateOk) return 'The broker terminal is switched off for your account.';

  const symbol = instrument?.symbol ?? 'This instrument';
  if (!isBrokerEligible(routing.market)) {
    return `${symbol} cannot be traded through a broker — it executes on your platform account.`;
  }

  // Name the brokers they have: "connect a broker" is unhelpful advice to
  // someone who already has two.
  const byCode = new Map(brokers.map((b) => [b.code.toUpperCase(), b]));
  const names = live.map((c) => byCode.get(c.broker.toUpperCase())?.name ?? c.broker).join(', ');
  return `None of your connected brokers (${names}) trades ${symbol}, so it executes on your platform account.`;
};
