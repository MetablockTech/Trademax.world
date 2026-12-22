import { create } from 'zustand';

import { tradingApi } from '@/api/trading.api';
import { isWorkingOrder } from '@/constants/trading';
import type { NormalisedError } from '@/types/api';
import type { ModifyOrderRequest, Order, PlaceOrderRequest } from '@/types/trading';
import { isNormalisedError, normaliseError } from '@/utils/errors';

import type { SyncStatus } from './positionsStore';

/**
 * Working (pending) orders, plus the order-submission path.
 *
 * Same preservation rule as positions: a failed refresh downgrades the
 * status label and leaves the list intact. A trader with a resting limit
 * at 122500 must never see it vanish because a poll timed out.
 */
interface OrdersState {
  orders: Order[];
  status: SyncStatus;
  lastConfirmedAt: number;
  error: NormalisedError | null;
  accountId: string | null;
  submitting: boolean;
  pendingIds: Set<string>;
  /** The most recent accepted order, for the success toast. */
  lastPlaced: Order | null;

  fetch: (accountId: string, options?: { silent?: boolean }) => Promise<void>;
  markStale: () => void;
  place: (request: PlaceOrderRequest) => Promise<Order>;
  modify: (orderId: string, changes: ModifyOrderRequest) => Promise<void>;
  cancel: (orderId: string) => Promise<void>;
  clearLastPlaced: () => void;
  reset: () => void;
}

const withoutPending = (set: Set<string>, id: string): Set<string> => {
  const next = new Set(set);
  next.delete(id);
  return next;
};

export const useOrdersStore = create<OrdersState>((set, get) => ({
  orders: [],
  status: 'idle',
  lastConfirmedAt: 0,
  error: null,
  accountId: null,
  submitting: false,
  pendingIds: new Set(),
  lastPlaced: null,

  async fetch(accountId, options = {}) {
    const hasExisting = get().orders.length > 0 || get().status !== 'idle';
    if (!options.silent) {
      set({ status: hasExisting ? 'reconciling' : 'loading', accountId });
    }
    try {
      const fresh = await tradingApi.openOrders(accountId);
      set({
        orders: fresh,
        status: 'live',
        lastConfirmedAt: Date.now(),
        error: null,
        accountId,
      });
    } catch (error) {
      const normalised = isNormalisedError(error) ? error : normaliseError(error, 'orders.fetch');
      // Keep the existing list. See positionsStore for the full reasoning.
      set({ status: hasExisting ? 'stale' : 'idle', error: normalised });
    }
  },

  markStale() {
    const { status } = get();
    if (status === 'live' || status === 'reconciling') set({ status: 'stale' });
  },

  /**
   * Submits an order.
   *
   * The request object is passed through untouched — the price the ticket
   * built is the price that goes on the wire (see `serialiseOrder`).
   *
   * On success the store does NOT optimistically insert a position or
   * mutate the book. It records the accepted order and lets reconciliation
   * fetch the authoritative result, because only the engine knows whether
   * this filled, partially filled, or rested (spec 23).
   */
  async place(request) {
    set({ submitting: true, error: null });
    try {
      const order = await tradingApi.placeOrder(request);

      set((state) => ({
        // A resting order joins the working list straight away; a filled
        // one does not belong there and will surface as a position once
        // reconciliation runs.
        orders: isWorkingOrder(order.status) ? [order, ...state.orders] : state.orders,
        lastPlaced: order,
        error: null,
      }));

      return order;
    } catch (error) {
      const normalised = isNormalisedError(error) ? error : normaliseError(error, 'orders.place');
      set({ error: normalised });
      throw normalised;
    } finally {
      set({ submitting: false });
    }
  },

  async modify(orderId, changes) {
    set((state) => ({ pendingIds: new Set(state.pendingIds).add(orderId) }));
    try {
      const updated = await tradingApi.modifyOrder(orderId, changes);
      set((state) => ({
        orders: state.orders.map((o) => (o.id === orderId ? updated : o)),
      }));
    } finally {
      set((state) => ({ pendingIds: withoutPending(state.pendingIds, orderId) }));
    }
  },

  async cancel(orderId) {
    set((state) => ({ pendingIds: new Set(state.pendingIds).add(orderId) }));
    try {
      await tradingApi.cancelOrder(orderId);
      // Remove locally for immediate feedback, then reconcile. A cancel
      // that the engine rejected will reappear on the next fetch.
      set((state) => ({ orders: state.orders.filter((o) => o.id !== orderId) }));
      const accountId = get().accountId;
      if (accountId) await get().fetch(accountId, { silent: true });
    } finally {
      set((state) => ({ pendingIds: withoutPending(state.pendingIds, orderId) }));
    }
  },

  clearLastPlaced() {
    set({ lastPlaced: null });
  },

  reset() {
    set({
      orders: [],
      status: 'idle',
      lastConfirmedAt: 0,
      error: null,
      accountId: null,
      submitting: false,
      pendingIds: new Set(),
      lastPlaced: null,
    });
  },
}));

// ── Selectors ────────────────────────────────────────────────────────
//
// A selector that BUILDS a value — filter, map, slice, an object literal —
// returns a new reference every call. zustand v5 compares snapshots by
// identity and has no equalityFn argument, so passing one of those straight to
// useStore() re-renders forever: React re-reads the snapshot after each render,
// sees a different array, renders again. It is not a slow screen, it is a
// screen that never paints — "Maximum update depth exceeded".
//
// So: the ones below marked DERIVED must be wrapped at the call site —
//   useOrdersStore(useShallow(selectWorkingOrders))
// The plain ones return a field or a primitive and are safe as they are.

/** DERIVED — wrap in useShallow. */
export const selectWorkingOrders = (s: OrdersState): Order[] =>
  s.orders.filter((o) => isWorkingOrder(o.status));

export const selectOrdersStatus = (s: OrdersState): SyncStatus => s.status;
export const selectOrderCount = (s: OrdersState): number =>
  s.orders.filter((o) => isWorkingOrder(o.status)).length;

/** DERIVED — wrap in useShallow, and memoise the factory call so the selector
 *  identity is stable too. */
export const selectOrdersForSymbol =
  (symbol: string) =>
  (s: OrdersState): Order[] =>
    s.orders.filter((o) => o.symbol === symbol && isWorkingOrder(o.status));

export const selectIsOrderPending =
  (orderId: string) =>
  (s: OrdersState): boolean =>
    s.pendingIds.has(orderId);
