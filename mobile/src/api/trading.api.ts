import { ENDPOINTS } from '@/constants/env';
import {
  ORDER_DESTINATION,
  ORDER_MODE,
  type OrderSide,
  type OrderStatus,
  type OrderType,
  type PositionStatus,
} from '@/constants/trading';
import type { ListQuery } from '@/types/api';
import type {
  ClosePositionRequest,
  ModifyOrderRequest,
  ModifyPositionRequest,
  Order,
  PlaceOrderRequest,
  Position,
  Trade,
} from '@/types/trading';

import { del, get, post, put } from './client';

interface RawOrder {
  _id?: string;
  id?: string;
  accountId: string;
  symbol: string;
  side: OrderSide;
  type: OrderType;
  status: OrderStatus;
  quantity: string;
  filledQuantity?: string;
  price?: string | null;
  stopPrice?: string | null;
  averageFillPrice?: string | null;
  avgFillPrice?: string | null;
  stopLoss?: string | null;
  takeProfit?: string | null;
  leverage?: number | null;
  createdAt: string;
  updatedAt?: string;
  /** The server's name for it. `rejectReason` is tolerated, never sent. */
  rejectionReason?: string | null;
  rejectReason?: string | null;
  cancellationReason?: string | null;
  /** MANUAL | ALGO | DESK. */
  source?: string | null;
}

/**
 * What /trading/positions/history actually answers with.
 *
 * `summary` is aggregated by the server over the WHOLE filtered period, not
 * over the page — which is the only reason it is carried through instead of
 * being recomputed on the client from whatever rows happened to arrive.
 */
interface RawPositionHistory {
  items?: RawPosition[];
  summary?: RawHistorySummary;
  pagination?: { page?: number; limit?: number; total?: number; pages?: number };
}

export interface RawHistorySummary {
  totalTrades?: number;
  totalLot?: number;
  netPnl?: number;
  wins?: number;
  losses?: number;
}

export interface PositionHistoryPage {
  trades: Trade[];
  /** Null when the server answered the older bare-array shape. */
  summary: RawHistorySummary | null;
  total: number;
}

interface RawPosition {
  _id?: string;
  id?: string;
  accountId: string;
  symbol: string;
  side: OrderSide;
  status: PositionStatus;
  quantity: string;
  closedQuantity?: string;
  entryPrice: string;
  currentPrice?: string | null;
  markPrice?: string | null;
  stopLoss?: string | null;
  takeProfit?: string | null;
  leverage?: number;
  margin?: string;
  unrealizedPnl?: string;
  realizedPnl?: string;
  commission?: string;
  swap?: string;
  openedAt: string;
  closedAt?: string | null;
  closeReason?: string | null;
  exitPrice?: string;
  /** Broker (A-book) rows only — see types/trading Position. */
  isBroker?: boolean;
  broker?: string | null;
  exchange?: string | null;
  /** Set by the server when a dealing-desk order opened or added to it. */
  deskPlaced?: boolean;
  /** The desk took this trade's profit back under the trading terms. */
  profitReversal?: { active?: boolean; amount?: string | null; currency?: string | null; reason?: string | null } | null;
}

export const adaptOrder = (raw: RawOrder): Order => ({
  id: String(raw._id ?? raw.id ?? ''),
  accountId: String(raw.accountId),
  symbol: raw.symbol.toUpperCase(),
  side: raw.side,
  type: raw.type,
  status: raw.status,
  quantity: raw.quantity,
  filledQuantity: raw.filledQuantity ?? '0',
  price: raw.price ?? null,
  stopPrice: raw.stopPrice ?? null,
  averageFillPrice: raw.averageFillPrice ?? raw.avgFillPrice ?? null,
  stopLoss: raw.stopLoss ?? null,
  takeProfit: raw.takeProfit ?? null,
  leverage: raw.leverage ?? null,
  createdAt: raw.createdAt,
  updatedAt: raw.updatedAt ?? raw.createdAt,
  // The server's field is `rejectionReason`. This read `rejectReason`, so it
  // was ALWAYS null and every rejection surfaced as "The broker gave no
  // reason" — hiding the one part of a rejection worth reading. Same class of
  // bug as the helpdesk `body`/`text` mismatch.
  rejectReason: raw.rejectionReason ?? raw.rejectReason ?? null,
  // Why the SYSTEM cancelled a pending order (e.g. INSTRUMENT_DISABLED), as
  // opposed to an order that was never accepted. Different field, different
  // meaning, and it was not carried at all.
  cancelReason: raw.cancellationReason ?? null,
  placedByDesk: raw.source === 'DESK',
});

export const adaptPosition = (raw: RawPosition): Position => ({
  id: String(raw._id ?? raw.id ?? ''),
  accountId: String(raw.accountId),
  symbol: raw.symbol.toUpperCase(),
  side: raw.side,
  status: raw.status,
  quantity: raw.quantity,
  closedQuantity: raw.closedQuantity ?? '0',
  entryPrice: raw.entryPrice,
  currentPrice: raw.currentPrice ?? raw.markPrice ?? null,
  stopLoss: raw.stopLoss ?? null,
  takeProfit: raw.takeProfit ?? null,
  leverage: raw.leverage ?? 1,
  margin: raw.margin ?? '0',
  unrealizedPnl: raw.unrealizedPnl ?? '0',
  realizedPnl: raw.realizedPnl ?? '0',
  commission: raw.commission ?? '0',
  swap: raw.swap ?? '0',
  openedAt: raw.openedAt,
  closedAt: raw.closedAt ?? null,
  closeReason: raw.closeReason ?? null,
  // Broker rows carry these; internal rows do not. `isBroker` is the flag
  // every downstream decision keys off — badge, close route, and whether
  // the row may touch account equity.
  isBroker: raw.isBroker === true,
  broker: raw.broker ?? null,
  exchange: raw.exchange ?? null,
  placedByDesk: raw.deskPlaced === true,
});

const adaptTrade = (raw: RawPosition): Trade => ({
  id: String(raw._id ?? raw.id ?? ''),
  symbol: raw.symbol.toUpperCase(),
  side: raw.side,
  quantity: raw.closedQuantity && raw.closedQuantity !== '0' ? raw.closedQuantity : raw.quantity,
  entryPrice: raw.entryPrice,
  exitPrice: raw.exitPrice ?? raw.currentPrice ?? '0',
  realizedPnl: raw.realizedPnl ?? '0',
  commission: raw.commission ?? '0',
  swap: raw.swap ?? '0',
  openedAt: raw.openedAt,
  closedAt: raw.closedAt ?? raw.openedAt,
  closeReason: raw.closeReason ?? null,
  placedByDesk: raw.deskPlaced === true,
  profitReversal: raw.profitReversal && raw.profitReversal.active
    ? {
        amount: String(raw.profitReversal.amount ?? '0'),
        currency: String(raw.profitReversal.currency ?? ''),
        reason: String(raw.profitReversal.reason ?? ''),
      }
    : null,
});

/**
 * Serialises the order ticket for the wire.
 *
 * -- THE EXACT-PRICE GUARANTEE (spec 7) -------------------------------
 * `price` and `stopPrice` are copied through as the STRINGS the trader
 * typed. They are never parsed to a float, never rounded to a tick, and
 * never swapped for the current bid/ask. If the ticket says 122500, the
 * body says "122500".
 *
 * This is why the whole app carries prices as strings: a single
 * Number(price) anywhere on this path would turn 122500.10 into
 * 122500.09999999999 and quietly reprice the trader's order.
 *
 * Any slippage is the execution venue's to report back. The client's job
 * is to state the request faithfully.
 * ---------------------------------------------------------------------
 */
export const serialiseOrder = (req: PlaceOrderRequest): Record<string, unknown> => {
  const body: Record<string, unknown> = {
    accountId: req.accountId,
    symbol: req.symbol.toUpperCase(),
    side: req.side,
    orderMode: req.orderMode,
    quantity: req.quantity,
    idempotencyKey: req.idempotencyKey,
  };

  // Only sent for non-market orders, and only verbatim.
  if (req.orderMode === ORDER_MODE.LIMIT && req.price !== undefined && req.price !== '') {
    body.price = req.price;
  }
  if (req.stopPrice !== undefined && req.stopPrice !== '') body.stopPrice = req.stopPrice;
  if (req.stopLoss !== undefined && req.stopLoss !== '') body.stopLoss = req.stopLoss;
  if (req.takeProfit !== undefined && req.takeProfit !== '') body.takeProfit = req.takeProfit;
  if (req.leverage !== undefined) body.leverage = req.leverage;

  // Sent ONLY when the trader picked the broker.
  //
  // Absent is not the same as PLATFORM here — it is, to the server, but
  // saying nothing is what the whole app did until now and it is the
  // behaviour every existing screen relies on. Sending `destination` on
  // every order would mean a screen that forgot to set it could send
  // `undefined` and read as a deliberate choice. Only the screens that
  // offer the choice set it, and only when it was made.
  if (req.destination === ORDER_DESTINATION.BROKER) {
    body.destination = ORDER_DESTINATION.BROKER;
    // Absent lets the server pick this user's default connection for the
    // instrument's market, which is what the web does too.
    if (req.broker) body.broker = req.broker;
  }

  return body;
};

export const tradingApi = {
  // -- Orders ---------------------------------------------------------
  async placeOrder(req: PlaceOrderRequest): Promise<Order> {
    const raw = await post<RawOrder>(
      ENDPOINTS.orders,
      serialiseOrder(req),
      {},
      'trading.placeOrder',
    );
    return adaptOrder(raw);
  },

  async openOrders(accountId?: string): Promise<Order[]> {
    const rows = await get<RawOrder[]>(
      ENDPOINTS.ordersOpen,
      { params: accountId ? { accountId } : {} },
      'trading.openOrders',
    );
    return (rows ?? []).map(adaptOrder);
  },

  async orderHistory(query: ListQuery & { accountId?: string } = {}): Promise<Order[]> {
    const rows = await get<RawOrder[]>(
      ENDPOINTS.ordersHistory,
      { params: query },
      'trading.orderHistory',
    );
    return (rows ?? []).map(adaptOrder);
  },

  async modifyOrder(orderId: string, changes: ModifyOrderRequest): Promise<Order> {
    // Same rule as placement: a modified price goes out exactly as entered.
    const raw = await put<RawOrder>(
      `${ENDPOINTS.orders}/${encodeURIComponent(orderId)}`,
      changes,
      {},
      'trading.modifyOrder',
    );
    return adaptOrder(raw);
  },

  async cancelOrder(orderId: string): Promise<void> {
    await del<void>(
      `${ENDPOINTS.orders}/${encodeURIComponent(orderId)}`,
      {},
      'trading.cancelOrder',
    );
  },

  // -- Positions ------------------------------------------------------
  /**
   * Open positions, optionally including the trader's own broker positions.
   *
   * ── WHY BROKER ROWS ARE OPT-IN ──────────────────────────────────────
   * They were briefly appended to every response and that pushed them into
   * clients that knew nothing about them — including this one, which
   * computed their P&L with internal-position maths and offered a Close
   * button that means something quite different at a real brokerage.
   *
   * So the caller asks — and asks with `any`, not `true`. This app treats
   * the broker account as independent of the platform account: the order
   * ticket routes to a broker from a demo account exactly as from a live
   * one, so the broker positions must be listed on a demo account too, or
   * the position a trader just opened would not appear. (`true` keeps the
   * server's demo exclusion, which the web terminal still relies on.)
   *
   * The server still refuses on its own terms: a user whose Broker Terminal
   * was switched off gets none, rather than being handed a Close button for
   * an account ops has revoked.
   */
  async positions(
    accountId?: string,
    options: { includeBroker?: boolean } = {},
  ): Promise<Position[]> {
    const rows = await get<RawPosition[]>(
      ENDPOINTS.positions,
      {
        params: {
          ...(accountId ? { accountId } : {}),
          ...(options.includeBroker ? { includeBroker: 'any' } : {}),
        },
      },
      'trading.positions',
    );
    return (rows ?? []).map(adaptPosition);
  },

  /**
   * Closed positions for a period.
   *
   * The endpoint answers an ENVELOPE — { items, summary, pagination } — not a
   * bare array. This read assumed an array and called .map on the object, so
   * the History tab died on load with "(rows ?? []).map is not a function"
   * and showed nothing at all. Both shapes are accepted now: an older server,
   * or any other caller that hands back a plain list, still works.
   *
   * The server's own summary is returned alongside, because it is aggregated
   * over the WHOLE filtered period while the page only carries one slice of
   * rows — totalling the visible rows would quietly under-report every figure
   * as soon as the period held more trades than one page.
   */
  async positionHistory(
    query: ListQuery & { accountId?: string } = {},
  ): Promise<PositionHistoryPage> {
    const body = await get<RawPositionHistory | RawPosition[]>(
      ENDPOINTS.positionsHistory,
      { params: query },
      'trading.positionHistory',
    );

    const envelope = Array.isArray(body) ? null : body ?? null;
    const rows = Array.isArray(body) ? body : envelope?.items ?? [];

    return {
      trades: (rows ?? []).map(adaptTrade),
      summary: envelope?.summary ?? null,
      total: Number(envelope?.pagination?.total ?? rows?.length ?? 0),
    };
  },

  async modifyPosition(positionId: string, changes: ModifyPositionRequest): Promise<Position> {
    const raw = await put<RawPosition>(
      `${ENDPOINTS.positions}/${encodeURIComponent(positionId)}`,
      changes,
      {},
      'trading.modifyPosition',
    );
    return adaptPosition(raw);
  },

  /** Full close when `quantity` is omitted, partial when it is given. */
  async closePosition(positionId: string, req: ClosePositionRequest = {}): Promise<void> {
    const suffix = req.quantity ? '/partial-close' : '/close';
    await post<void>(
      `${ENDPOINTS.positions}/${encodeURIComponent(positionId)}${suffix}`,
      req.quantity ? { quantity: req.quantity } : {},
      {},
      'trading.closePosition',
    );
  },
};
