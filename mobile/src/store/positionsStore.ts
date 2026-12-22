import { create } from 'zustand';

import { tradingApi } from '@/api/trading.api';
import { snapshotCache } from '@/services/snapshotCache';
import type { NormalisedError } from '@/types/api';
import type { ClosePositionRequest, ModifyPositionRequest, Position } from '@/types/trading';
import { isNormalisedError, normaliseError } from '@/utils/errors';
import { logger } from '@/utils/logger';

/**
 * Open positions — the state the app is least allowed to get wrong.
 *
 * ── THE PRESERVATION RULE (spec 12) ───────────────────────────────────
 * Position state is NEVER cleared by a failure. Not by a dropped socket,
 * not by a failed request, not by a backgrounded app, not by a 500.
 *
 * `positions` is replaced in exactly one circumstance: a fetch that
 * SUCCEEDED and returned an authoritative list. Every other path either
 * leaves the list untouched or only changes its `sync` label.
 *
 * The reason is blunt. A trader glancing at a phone with 0.10 BTCUSD open
 * and seeing an empty list will act on it — close a hedge, double down,
 * call the desk. "No data" and "no position" are completely different
 * facts, and the UI must never conflate them. So absence of data is shown
 * as a STALE badge over the last known truth, never as a flat book.
 * ──────────────────────────────────────────────────────────────────────
 */

export type SyncStatus =
  /** Nothing loaded yet this session. */
  | 'idle'
  /** First load in flight; nothing to show yet. */
  | 'loading'
  /** Showing server-confirmed state. */
  | 'live'
  /** Showing the last confirmed state; the link is down or a fetch failed. */
  | 'stale'
  /** A refetch is in flight while stale state stays on screen. */
  | 'reconciling';

interface PositionsState {
  positions: Position[];
  status: SyncStatus;
  /** Epoch ms the server last confirmed this list. */
  lastConfirmedAt: number;
  error: NormalisedError | null;
  accountId: string | null;
  /** Ids with an in-flight close/modify, so rows can disable themselves. */
  pendingIds: Set<string>;

  hydrateFromCache: (accountId: string) => Promise<void>;
  fetch: (accountId: string, options?: { silent?: boolean }) => Promise<void>;
  markStale: () => void;
  closePosition: (positionId: string, req?: ClosePositionRequest) => Promise<void>;
  modifyPosition: (positionId: string, changes: ModifyPositionRequest) => Promise<void>;
  reset: () => void;
}

const withoutPending = (set: Set<string>, id: string): Set<string> => {
  const next = new Set(set);
  next.delete(id);
  return next;
};

export const usePositionsStore = create<PositionsState>((set, get) => ({
  positions: [],
  status: 'idle',
  lastConfirmedAt: 0,
  error: null,
  accountId: null,
  pendingIds: new Set(),

  /**
   * Seeds from disk at launch. The status stays STALE — this data has not
   * been confirmed by the server in this session and must not be
   * presented as live.
   */
  async hydrateFromCache(accountId) {
    const cached = await snapshotCache.load(accountId);
    if (!cached) {
      set({ accountId });
      return;
    }
    // Only seed if we have nothing newer already in memory.
    if (get().lastConfirmedAt >= cached.confirmedAt) {
      set({ accountId });
      return;
    }
    logger.info(`[positions] hydrated ${cached.positions.length} from cache`);
    set({
      accountId,
      positions: cached.positions,
      lastConfirmedAt: cached.confirmedAt,
      status: 'stale',
    });
  },

  /**
   * The ONLY writer of `positions`.
   *
   * `silent` is used by background reconciliation so a routine refresh
   * does not flash a spinner over a list the trader is reading.
   */
  async fetch(accountId, options = {}) {
    const { status, positions } = get();
    const hasExisting = positions.length > 0 || status === 'live' || status === 'stale';

    if (!options.silent) {
      set({ status: hasExisting ? 'reconciling' : 'loading', accountId });
    }

    try {
      // Broker rows included, on ANY account (the api layer asks with `any`):
      // the order ticket routes to a broker from a demo account too, so the
      // position that opens must show here as well. The server still omits
      // them for a user whose Broker Terminal is off — and NOT asking would
      // hide positions a trader genuinely holds.
      const fresh = await tradingApi.positions(accountId, { includeBroker: true });
      const confirmedAt = Date.now();

      set({
        positions: fresh,
        status: 'live',
        lastConfirmedAt: confirmedAt,
        error: null,
        accountId,
      });

      // Persist so a cold start on a dead network still shows the book.
      void snapshotCache.save({
        accountId,
        positions: fresh,
        orders: [],
        balance: null,
        confirmedAt,
      });
    } catch (error) {
      const normalised = isNormalisedError(error)
        ? error
        : normaliseError(error, 'positions.fetch');

      // THE CRITICAL BRANCH. Record the failure, degrade the label, and
      // leave `positions` exactly as it was. There is no code path here
      // that writes an empty array.
      set({
        status: hasExisting ? 'stale' : 'idle',
        error: normalised,
      });
      logger.warn('[positions] fetch failed — keeping last confirmed state', normalised.kind);
    }
  },

  /**
   * Called when the socket drops. Relabels only: the list survives
   * untouched, which is the whole point.
   */
  markStale() {
    const { status } = get();
    if (status === 'live' || status === 'reconciling') set({ status: 'stale' });
  },

  async closePosition(positionId, req = {}) {
    set((state) => ({ pendingIds: new Set(state.pendingIds).add(positionId) }));
    try {
      await tradingApi.closePosition(positionId, req);
      // The close is not applied locally. The server owns position state;
      // we refetch and take its answer, which also picks up the realised
      // P&L and any partial-fill remainder correctly (spec 23).
      const accountId = get().accountId;
      if (accountId) await get().fetch(accountId, { silent: true });
    } finally {
      set((state) => ({ pendingIds: withoutPending(state.pendingIds, positionId) }));
    }
  },

  async modifyPosition(positionId, changes) {
    set((state) => ({ pendingIds: new Set(state.pendingIds).add(positionId) }));
    try {
      const updated = await tradingApi.modifyPosition(positionId, changes);
      // A single-position response is safe to merge in place — it is the
      // server's own record of that row, not a client guess.
      set((state) => ({
        positions: state.positions.map((p) => (p.id === positionId ? updated : p)),
      }));
    } finally {
      set((state) => ({ pendingIds: withoutPending(state.pendingIds, positionId) }));
    }
  },

  /** Sign-out only. The one legitimate reason to empty the book. */
  reset() {
    set({
      positions: [],
      status: 'idle',
      lastConfirmedAt: 0,
      error: null,
      accountId: null,
      pendingIds: new Set(),
    });
  },
}));

// ── Selectors ────────────────────────────────────────────────────────
// Components subscribe through these so a change to one field does not
// re-render every consumer of the store (spec 19).

export const selectPositions = (s: PositionsState): Position[] => s.positions;
export const selectPositionCount = (s: PositionsState): number => s.positions.length;
export const selectPositionsStatus = (s: PositionsState): SyncStatus => s.status;
export const selectLastConfirmedAt = (s: PositionsState): number => s.lastConfirmedAt;

/**
 * Positions on one symbol.
 *
 * MUST be wrapped in `useShallow` at the call site — it filters, so it returns
 * a new array every call, and zustand v5 compares snapshots by identity. Used
 * bare it re-renders forever: InstrumentDetailScreen did exactly that and died
 * with "Maximum update depth exceeded" as soon as an instrument was opened.
 *
 *   const rows = usePositionsStore(
 *     useShallow((s) => s.positions.filter((p) => p.symbol === sym)),
 *   );
 *
 * Kept for callers outside a component (getState().positions), where there is
 * no snapshot comparison and the factory is safe.
 */
export const selectPositionsForSymbol =
  (symbol: string) =>
  (s: PositionsState): Position[] =>
    s.positions.filter((p) => p.symbol === symbol);

export const selectIsPending =
  (positionId: string) =>
  (s: PositionsState): boolean =>
    s.pendingIds.has(positionId);

/** Symbols with an open position — these must stay subscribed for marks. */
export const selectOpenSymbols = (s: PositionsState): string[] =>
  Array.from(new Set(s.positions.map((p) => p.symbol)));
