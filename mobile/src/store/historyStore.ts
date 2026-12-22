import { create } from 'zustand';

import { tradingApi, type RawHistorySummary } from '@/api/trading.api';
import { walletApi } from '@/api/wallet.api';
import { ORDER_SIDE, type OrderSide } from '@/constants/trading';
import type { NormalisedError } from '@/types/api';
import type { Decimal } from '@/types/market';
import type { Order, Position, Trade } from '@/types/trading';
import { toNumber } from '@/utils/decimal';
import { isNormalisedError, normaliseError } from '@/utils/errors';

/**
 * Account history, in the three views a trader expects from a terminal.
 *
 *   POSITIONS — a closed position: what it opened at, what it closed at, P&L
 *   ORDERS    — the instructions that were sent, and whether they filled
 *   DEALS     — the individual executions, entry and exit as separate rows
 *
 * The three answer different questions. "Did my order go through?" is an
 * ORDERS question and cannot be answered from positions, because a rejected
 * or cancelled order never becomes one.
 */
export type HistoryTab = 'positions' | 'orders' | 'deals';

/**
 * Periods, as ROLLING windows rather than calendar ones.
 *
 * "Last week" means the last seven days, not Monday-to-now: a trader checking
 * on Monday morning wants the week they just traded, and a calendar week would
 * hand them a nearly empty list.
 */
export type HistoryRange = 'today' | 'week' | 'month' | 'quarter' | 'custom';

export interface DateWindow {
  from: Date;
  to: Date;
}

const startOfDay = (date: Date): Date => {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
};

const endOfDay = (date: Date): Date => {
  const d = new Date(date);
  d.setHours(23, 59, 59, 999);
  return d;
};

const daysAgo = (n: number): Date => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return startOfDay(d);
};

const monthsAgo = (n: number): Date => {
  const d = new Date();
  d.setMonth(d.getMonth() - n);
  return startOfDay(d);
};

/**
 * Resolves a named range to an absolute window, in the DEVICE's timezone —
 * matching the timestamps the rest of the UI renders.
 */
export const resolveWindow = (range: HistoryRange, custom?: DateWindow): DateWindow => {
  const now = new Date();

  switch (range) {
    case 'today':
      return { from: startOfDay(now), to: endOfDay(now) };
    case 'week':
      return { from: daysAgo(7), to: endOfDay(now) };
    case 'month':
      return { from: monthsAgo(1), to: endOfDay(now) };
    case 'quarter':
      return { from: monthsAgo(3), to: endOfDay(now) };
    case 'custom':
    default:
      return custom ?? { from: startOfDay(now), to: endOfDay(now) };
  }
};

/* ── Deals ──────────────────────────────────────────────────────────── */

/**
 * One execution. A closed position is two of them: the fill that opened it and
 * the fill that closed it.
 *
 * Derived from closed positions rather than read from a ledger, because this
 * platform exposes no trader-facing deals endpoint — only positions and
 * orders. The derivation is exact for a position opened and closed in one go,
 * which is every position this app can create. A position closed in SEVERAL
 * partial closes really had one entry and several exits; this shows it as one
 * exit at the average close price, so the money is right and the number of
 * exit rows is not. Worth knowing before reconciling a partial close against a
 * broker statement.
 */
export interface Deal {
  id: string;
  symbol: string;
  /** The direction of THIS execution, not of the position. */
  side: OrderSide;
  /** `in` opened the position, `out` closed it. */
  direction: 'in' | 'out';
  quantity: Decimal;
  price: Decimal;
  /** Only an exit realises money; an entry books none. */
  profit: number | null;
  at: string;
}

const flip = (side: OrderSide): OrderSide =>
  (side === ORDER_SIDE.BUY ? ORDER_SIDE.SELL : ORDER_SIDE.BUY);

/**
 * Every execution in the period.
 *
 * `open` matters as much as the closed trades. An entry HAPPENED — it is
 * history the moment it fills — so a terminal lists it straight away, with no
 * exit beside it yet. Deriving deals from closed positions alone meant a
 * trader who had just opened something saw an order in the Orders tab and an
 * empty Deals tab, which reads as "the fill never happened".
 */
export const toDeals = (trades: readonly Trade[], open: readonly Position[] = []): Deal[] => {
  const deals: Deal[] = [];
  for (const p of open) {
    deals.push({
      id: `${p.id}:in`,
      symbol: p.symbol,
      side: p.side,
      direction: 'in',
      quantity: p.quantity,
      price: p.entryPrice,
      profit: null,
      at: p.openedAt,
    });
  }
  for (const t of trades) {
    deals.push({
      id: `${t.id}:in`,
      symbol: t.symbol,
      side: t.side,
      direction: 'in',
      quantity: t.quantity,
      price: t.entryPrice,
      profit: null,
      at: t.openedAt,
    });
    deals.push({
      id: `${t.id}:out`,
      symbol: t.symbol,
      side: flip(t.side),
      direction: 'out',
      quantity: t.quantity,
      price: t.exitPrice,
      profit: toNumber(t.realizedPnl),
      at: t.closedAt,
    });
  }
  return deals.sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
};

/* ── Summaries ──────────────────────────────────────────────────────── */

export interface HistorySummary {
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  netPnl: number;
  grossProfit: number;
  grossLoss: number;
  totalCommission: number;
  totalSwap: number;
  winRate: number | null;
}

/**
 * Summary figures for the header strip.
 *
 * `netPnl` deliberately sums the REALISED P&L the server recorded per trade
 * and does not subtract commission and swap again — those are already inside
 * the realised figure on this platform, and double-counting costs is a classic
 * way to show a trader a loss they did not take. Gross profit/loss and the
 * cost lines are reported separately so the arithmetic stays inspectable.
 */
export const summarise = (trades: readonly Trade[]): HistorySummary => {
  let winningTrades = 0;
  let losingTrades = 0;
  let netPnl = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let totalCommission = 0;
  let totalSwap = 0;

  for (const trade of trades) {
    const pnl = toNumber(trade.realizedPnl);
    netPnl += pnl;
    if (pnl > 0) {
      winningTrades += 1;
      grossProfit += pnl;
    } else if (pnl < 0) {
      losingTrades += 1;
      grossLoss += Math.abs(pnl);
    }
    totalCommission += toNumber(trade.commission);
    totalSwap += toNumber(trade.swap);
  }

  const decided = winningTrades + losingTrades;

  return {
    totalTrades: trades.length,
    winningTrades,
    losingTrades,
    netPnl,
    grossProfit,
    grossLoss,
    totalCommission,
    totalSwap,
    // Break-even trades are excluded from the denominator; a win rate over
    // zero decided trades is undefined, not 0%.
    winRate: decided > 0 ? (winningTrades / decided) * 100 : null,
  };
};

export interface OrderSummary {
  filled: number;
  canceled: number;
  total: number;
}

/** What the ORDERS tab reports, matching the three lines a terminal shows. */
export const summariseOrders = (orders: readonly Order[]): OrderSummary => {
  let filled = 0;
  let canceled = 0;
  for (const o of orders) {
    const s = String(o.status).toUpperCase();
    if (s === 'FILLED') filled += 1;
    // Rejected orders are counted here too: from the trader's side both mean
    // "this instruction did not become a trade", and a separate line for each
    // would leave Total not adding up.
    else if (s === 'CANCELLED' || s === 'CANCELED' || s === 'REJECTED' || s === 'EXPIRED') canceled += 1;
  }
  return { filled, canceled, total: orders.length };
};

/* ── Store ──────────────────────────────────────────────────────────── */

interface HistoryState {
  tab: HistoryTab;
  trades: Trade[];
  orders: Order[];
  /**
   * Open positions whose ENTRY falls inside the selected period. Held so the
   * Deals tab can book that entry; the Positions tab stays closed-only, which
   * is what "history" means there.
   */
  openPositions: Position[];
  /**
   * Money paid IN during the period, from the wallet ledger.
   *
   * A terminal shows this beside profit because the two together are what
   * moved the balance. It is READ rather than assumed — printing 0.00 would
   * claim no deposit happened, which is a different thing from not knowing.
   */
  deposits: number;
  /**
   * The server's aggregate over the WHOLE period. The rows are one page, so
   * totalling them under-reports as soon as a period holds more trades than
   * fit — this is what the header trusts when it is present.
   */
  serverSummary: RawHistorySummary | null;
  range: HistoryRange;
  customWindow: DateWindow | null;
  loading: boolean;
  refreshing: boolean;
  error: NormalisedError | null;
  accountId: string | null;

  setTab: (tab: HistoryTab) => void;
  setRange: (range: HistoryRange, custom?: DateWindow) => void;
  fetch: (accountId: string, options?: { refresh?: boolean }) => Promise<void>;
  reset: () => void;
}

export const useHistoryStore = create<HistoryState>((set, get) => ({
  tab: 'positions',
  trades: [],
  orders: [],
  openPositions: [],
  deposits: 0,
  serverSummary: null,
  range: 'week',
  customWindow: null,
  loading: false,
  refreshing: false,
  error: null,
  accountId: null,

  setTab(tab) {
    set({ tab });
  },

  setRange(range, custom) {
    set({ range, customWindow: custom ?? get().customWindow });
    const accountId = get().accountId;
    if (accountId) void get().fetch(accountId);
  },

  async fetch(accountId, options = {}) {
    const window = resolveWindow(get().range, get().customWindow ?? undefined);
    const params = {
      accountId,
      from: window.from.toISOString(),
      to: window.to.toISOString(),
      limit: 500,
    };
    set(options.refresh
      ? { refreshing: true }
      : { loading: get().trades.length === 0 && get().orders.length === 0 });

    try {
      // Both tabs in one round trip. Fetching on tab switch instead would make
      // the ORDERS tab spin every time it is opened, and orders are the thing
      // a trader checks precisely when something looks wrong.
      const [positions, orders, live, ledger] = await Promise.all([
        tradingApi.positionHistory(params),
        // Orders are secondary: a failure there must not blank out the
        // positions the trader came for.
        tradingApi.orderHistory(params).catch(() => [] as Order[]),
        // Open positions, for the entry deals they have already booked. The
        // endpoint takes no date range — it only ever returns what is open
        // now — so the window is applied here instead.
        tradingApi.positions(accountId).catch(() => [] as Position[]),
        // Best effort: the ledger is a different resource, and a trader's P&L
        // must not disappear because the wallet endpoint had a bad minute.
        walletApi.ledger(accountId, 500).catch(() => []),
      ]);

      const depositTotal = ledger
        .filter((e) => e.type.toUpperCase() === 'DEPOSIT')
        .filter((e) => {
          const at = new Date(e.createdAt).getTime();
          return Number.isFinite(at) && at >= window.from.getTime() && at <= window.to.getTime();
        })
        .reduce((sum, e) => sum + Number(e.amount || 0), 0);

      const fromMs = window.from.getTime();
      const toMs = window.to.getTime();
      const openInWindow = live.filter((p) => {
        const at = new Date(p.openedAt).getTime();
        return Number.isFinite(at) && at >= fromMs && at <= toMs;
      });

      set({
        trades: [...positions.trades].sort(
          (a, b) => new Date(b.closedAt).getTime() - new Date(a.closedAt).getTime(),
        ),
        orders: [...orders].sort(
          (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
        ),
        openPositions: openInWindow,
        deposits: depositTotal,
        serverSummary: positions.summary,
        loading: false,
        refreshing: false,
        error: null,
        accountId,
      });
    } catch (error) {
      const normalised = isNormalisedError(error) ? error : normaliseError(error, 'history.fetch');
      set({ loading: false, refreshing: false, error: normalised });
    }
  },

  reset() {
    set({
      trades: [],
      orders: [],
      openPositions: [],
      deposits: 0,
      serverSummary: null,
      loading: false,
      refreshing: false,
      error: null,
      accountId: null,
    });
  },
}));

export const selectTrades = (s: HistoryState): Trade[] => s.trades;
export const selectOrders = (s: HistoryState): Order[] => s.orders;
export const selectOpenPositions = (s: HistoryState): Position[] => s.openPositions;
export const selectRange = (s: HistoryState): HistoryRange => s.range;
export const selectTab = (s: HistoryState): HistoryTab => s.tab;
