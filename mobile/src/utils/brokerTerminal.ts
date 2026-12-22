import type {
  BrokerFunds,
  BrokerOrder,
  BrokerOrderAck,
  BrokerOrderType,
  BrokerPosition,
  BrokerProductType,
  BrokerSide,
  BrokerValidity,
  PlaceBrokerOrderRequest,
} from '@/types/broker';

import { isPositiveDecimal, toNumber, toNumberOrNull } from './decimal';

/**
 * The Broker Terminal's decisions — the order pad, the order book and the
 * portfolio — kept pure, so each can be pinned by a test.
 *
 * ── THE BROKER'S MARKET DECIDES THE FORM ──────────────────────────────
 * An Indian broker trades whole shares on an exchange, with a product type
 * and a validity. An MT4/MT5 broker trades lots and has no exchange, product
 * or stop order type the adapter can place. The catalogue says which market a
 * broker serves; nothing here names a broker.
 * ──────────────────────────────────────────────────────────────────────
 */

export type BrokerMarket = 'INDIAN' | 'FOREX' | 'CRYPTO' | (string & {});

/** INDIAN wins when listed; with no catalogue yet the pad assumes INDIAN, as the web does. */
export const marketOf = (markets: readonly string[] | null | undefined): BrokerMarket => {
  if (!markets || markets.length === 0) return 'INDIAN';
  const upper = markets.map((m) => m.toUpperCase());
  return upper.includes('INDIAN') ? 'INDIAN' : (upper[0] as BrokerMarket);
};

export const ORDER_TYPE_OPTIONS: readonly { value: BrokerOrderType; label: string }[] = [
  { value: 'MARKET', label: 'Market' },
  { value: 'LIMIT', label: 'Limit' },
  { value: 'SL', label: 'Stop-loss' },
  { value: 'SL_M', label: 'SL-Market' },
];

export const PRODUCT_OPTIONS: readonly { value: BrokerProductType; label: string }[] = [
  { value: 'INTRADAY', label: 'Intraday' },
  { value: 'DELIVERY', label: 'Delivery' },
  { value: 'MARGIN', label: 'Margin' },
  { value: 'MTF', label: 'MTF' },
];

export const VALIDITY_OPTIONS: readonly { value: BrokerValidity; label: string }[] = [
  { value: 'DAY', label: 'Day' },
  { value: 'IOC', label: 'IOC' },
];

/** The exchanges the pad offers for an Indian broker. */
export const PAD_EXCHANGES = ['NSE', 'BSE', 'NFO', 'BFO', 'MCX'] as const;

export const needsPrice = (type: BrokerOrderType): boolean => type === 'LIMIT' || type === 'SL';
export const needsTrigger = (type: BrokerOrderType): boolean => type === 'SL' || type === 'SL_M';

/**
 * MT4/MT5 has no stop order the adapter can place — it refuses SL / SL_M
 * rather than fill them at market — so only an Indian pad offers them.
 */
export const orderTypesFor = (market: BrokerMarket): readonly { value: BrokerOrderType; label: string }[] =>
  market === 'INDIAN'
    ? ORDER_TYPE_OPTIONS
    : ORDER_TYPE_OPTIONS.filter((o) => o.value === 'MARKET' || o.value === 'LIMIT');

/**
 * The size field by market: whole shares on an Indian exchange, LOTS on
 * forex (1.00 lot is 100,000 units — not one of anything), fractions of a
 * coin on crypto.
 */
export const qtyFieldFor = (market: BrokerMarket): { label: string; placeholder: string; hint: string | null } => {
  if (market === 'INDIAN') return { label: 'Quantity', placeholder: '0', hint: null };
  if (market === 'FOREX') return { label: 'Lots', placeholder: '0.01', hint: '0.01 = micro lot · 1.00 = 100,000 units' };
  return { label: 'Quantity', placeholder: '0.00', hint: null };
};

export interface OrderPadForm {
  symbol: string;
  qty: string;
  orderType: BrokerOrderType;
  price: string;
  triggerPrice: string;
  exchange: string;
  productType: BrokerProductType;
  validity: BrokerValidity;
}

export const emptyOrderPad = (): OrderPadForm => ({
  symbol: '',
  qty: '',
  orderType: 'MARKET',
  price: '',
  triggerPrice: '',
  exchange: 'NSE',
  productType: 'INTRADAY',
  validity: 'DAY',
});

/**
 * Which market an instrument belongs to — field for field the server's
 * marketClassifier, so the pad refuses the orders the server would refuse,
 * before they go rather than after.
 */
const INDIAN_EXCHANGES = new Set(['NSE', 'BSE', 'NFO', 'BFO', 'MCX', 'NCDEX', 'CDS', 'BCD']);

export const classifyMarket = (
  inst: { exchange?: string | null; category?: string | null } | null | undefined,
): string | null => {
  if (!inst) return null;
  if (inst.exchange && INDIAN_EXCHANGES.has(String(inst.exchange).toUpperCase())) return 'INDIAN';
  const cat = String(inst.category ?? '').toUpperCase();
  return cat || null;
};

export const MARKET_LABEL: Record<string, string> = {
  INDIAN: 'an Indian exchange instrument',
  CRYPTO: 'crypto',
  FOREX: 'forex',
  COMMODITY: 'a commodity',
  INDEX: 'an index',
  STOCK: 'a stock',
};

/**
 * Does this broker trade the typed symbol? Answered only when BOTH are
 * known. A symbol the platform catalogue does not list is never blocked —
 * the broker may carry it, and refusing it would invent a rule the server
 * does not have.
 */
export const isWrongMarket = (
  brokerMarkets: readonly string[] | null | undefined,
  symbolMarket: string | null,
): boolean =>
  !!(brokerMarkets && brokerMarkets.length && symbolMarket &&
    !brokerMarkets.map((m) => m.toUpperCase()).includes(symbolMarket));

/** The pad's checks, in the web pad's order and words. Null = ready to send. */
export const validateOrderPad = (
  form: OrderPadForm,
  ctx: { market: BrokerMarket; wrongMarket: boolean; broker: string | null },
): string | null => {
  const symbol = form.symbol.trim();
  if (!symbol) return 'Enter a symbol';
  if (ctx.wrongMarket) {
    return `${ctx.broker ?? 'This broker'} cannot trade ${symbol.toUpperCase()} — place it on your platform account.`;
  }
  const qtyLabel = qtyFieldFor(ctx.market).label.toLowerCase();
  if (!isPositiveDecimal(form.qty.trim())) return `Enter a valid ${qtyLabel}`;
  if (ctx.market === 'INDIAN' && !/^\d+$/.test(form.qty.trim())) return 'Quantity must be a whole number';
  if (needsPrice(form.orderType) && !isPositiveDecimal(form.price.trim())) return 'This order type needs a price';
  if (needsTrigger(form.orderType) && !isPositiveDecimal(form.triggerPrice.trim())) {
    return 'This order type needs a trigger price';
  }
  return null;
};

/**
 * Pad → request. Exchange, product and validity go ONLY for an Indian broker
 * (the MT and crypto adapters drop them, and sending them would put values in
 * our order record that never reached the broker). Price and trigger only for
 * the types that use them.
 */
export const buildPlaceBrokerOrder = (
  form: OrderPadForm,
  side: BrokerSide,
  ctx: { broker: string | null; market: BrokerMarket; clientOrderId: string },
): PlaceBrokerOrderRequest => ({
  ...(ctx.broker ? { broker: ctx.broker } : {}),
  clientOrderId: ctx.clientOrderId,
  symbol: form.symbol.trim().toUpperCase(),
  side,
  qty: form.qty.trim(),
  orderType: form.orderType,
  ...(ctx.market === 'INDIAN'
    ? { exchange: form.exchange, productType: form.productType, validity: form.validity }
    : {}),
  ...(needsPrice(form.orderType) ? { price: form.price.trim() } : {}),
  ...(needsTrigger(form.orderType) ? { triggerPrice: form.triggerPrice.trim() } : {}),
});

/**
 * A fresh idempotency key in the server's format, `PX-YYYYMMDD-XXXXXXXX`.
 * One per order ATTEMPT, reused on a retry of that attempt — the server
 * treats a repeated key as the same order, which is what makes a retry after
 * a dropped response safe on a phone link. The date is the IST trading date,
 * as the server mints its own (the broker's order-book day, not the device's).
 */
export const newClientOrderId = (at: Date = new Date(), random: () => number = Math.random): string => {
  const ist = new Date(at.getTime() + 330 * 60_000);
  const day =
    `${ist.getUTCFullYear()}` +
    `${String(ist.getUTCMonth() + 1).padStart(2, '0')}` +
    `${String(ist.getUTCDate()).padStart(2, '0')}`;
  let hex = '';
  for (let i = 0; i < 8; i += 1) hex += Math.floor(random() * 16).toString(16);
  return `PX-${day}-${hex.toUpperCase()}`;
};

/**
 * What the trader is told after a placement. "Accepted" is not "done":
 * unless the ack already says FILLED the order has only been handed over,
 * and the Status column tells them what the exchange made of it.
 */
export const ackMessage = (
  ack: BrokerOrderAck,
  req: Pick<PlaceBrokerOrderRequest, 'side' | 'qty' | 'symbol'>,
  broker: string | null,
): string =>
  /FILLED/.test(ack.status)
    ? `${req.side} ${req.qty} ${req.symbol} — filled`
    : `${req.side} ${req.qty} ${req.symbol} — sent to ${broker ?? ack.broker ?? 'your broker'}. Watch the Status column for the result.`;

/**
 * What the pad may say about money before an order goes. ADVISORY only —
 * the broker's own risk system decides, and refusing an order it would have
 * taken is the worse mistake. A cost is estimated only when a price was
 * typed: a MARKET order carries none, and a figure made from a stale quote
 * would read as authoritative.
 */
export interface PadFundsAdvice {
  cash: number | null;
  /** The broker's own currency; null when it sent no funds. */
  currency: string | null;
  estCost: number | null;
  /** A BUY with nothing available. */
  noCash: boolean;
  /** A BUY whose priced cost exceeds what is available. */
  shortCash: boolean;
  /** The broker has switched trading off for this account. */
  brokerBlocked: boolean;
}

export const padFundsAdvice = (
  form: Pick<OrderPadForm, 'qty' | 'price' | 'orderType'>,
  side: BrokerSide,
  funds: BrokerFunds | null,
): PadFundsAdvice => {
  const cash = funds ? toNumberOrNull(funds.availableCash) : null;
  const qty = toNumber(form.qty);
  const px = toNumber(form.price);
  const estCost = needsPrice(form.orderType) && qty > 0 && px > 0 ? qty * px : null;
  // A SELL of something already held needs no cash.
  const isBuy = side === 'BUY';
  return {
    cash,
    currency: funds?.currency ?? null,
    estCost,
    noCash: isBuy && cash !== null && cash <= 0,
    shortCash: isBuy && cash !== null && cash > 0 && estCost !== null && estCost > cash,
    brokerBlocked: !!funds && funds.tradeAllowed === false,
  };
};

// ── Statuses ─────────────────────────────────────────────────────────────

/** Final — no cancel is possible. */
export const TERMINAL_STATUSES: readonly string[] = ['FILLED', 'CANCELLED', 'REJECTED', 'EXPIRED', 'FAILED'];
export const isTerminal = (status: string): boolean => TERMINAL_STATUSES.includes(status);

/**
 * What a status MEANS to the person who pressed the button. BROKER_ACCEPTED
 * only says the broker's API took the request — the exchange has not seen it
 * and margin is unchecked — so it is "Sent to broker", never anything that
 * reads as done. An unknown status shows raw; a swallowed one would be worse.
 */
const STATUS_LABEL: Record<string, string> = {
  CREATED: 'Submitting',
  VALIDATED: 'Submitting',
  QUEUED: 'Submitting',
  BROKER_ACCEPTED: 'Sent to broker',
  EXCHANGE_ACCEPTED: 'Working',
  PENDING: 'Working',
  OPEN: 'Working',
  PARTIALLY_FILLED: 'Part filled',
  FILLED: 'Filled',
  CANCELLED: 'Cancelled',
  REJECTED: 'Rejected',
  EXPIRED: 'Expired',
  FAILED: 'Failed',
};

export const statusLabel = (status: string): string => STATUS_LABEL[status] ?? status.replace(/_/g, ' ');

export type StatusTone = 'up' | 'down' | 'muted' | 'accent';

export const statusTone = (status: string): StatusTone => {
  if (status === 'FILLED' || status === 'ACTIVE') return 'up';
  if (['REJECTED', 'FAILED', 'INVALID', 'EXPIRED', 'ERROR'].includes(status)) return 'down';
  if (['CANCELLED', 'DISCONNECTED', 'REVOKED'].includes(status)) return 'muted';
  return 'accent';
};

/** `SL_M` → `SL-M`. */
export const orderTypeLabel = (type: string): string => type.replace('_', '-');

/** A position's side in trader terms. FLAT (or anything unknown) shows as sent. */
export const positionSideLabel = (side: string): string =>
  side === 'BUY' ? 'LONG' : side === 'SELL' ? 'SHORT' : side;

/**
 * Decimals for a broker PRICE (not money), by magnitude, as terminals do it:
 * an FX pair below 10 needs 5, an index or a crypto price 2. Through a
 * 2-decimal money formatter EURUSD read "1.15" for the next 500 pips.
 */
export const brokerPriceDecimals = (value: string | number): number => {
  const abs = Math.abs(toNumber(value));
  return abs >= 1000 ? 2 : abs >= 10 ? 3 : abs >= 1 ? 5 : 6;
};

/**
 * The currency an order-book price is in: rupees on an Indian broker, and
 * deliberately none elsewhere — EURUSD 1.09 is in the pair's quote currency,
 * not the account's, so any symbol stamped on it would be a guess.
 */
export const orderPriceCurrency = (markets: readonly string[] | null | undefined): 'INR' | null =>
  !markets || markets.map((m) => m.toUpperCase()).includes('INDIAN') ? 'INR' : null;

// ── The order book ↔ the positions it opened ─────────────────────────────

/** A row's identity: our id, else the broker's (a trade opened in the MT terminal has none of ours). */
export const orderRowKey = (o: Pick<BrokerOrder, 'clientOrderId' | 'orderId' | 'broker'>): string =>
  o.clientOrderId ?? `${o.broker ?? ''}:${o.orderId ?? ''}`;

/** Open positions only — a zero-quantity row is a closed one the broker still lists. */
export const openPositions = (positions: readonly BrokerPosition[]): BrokerPosition[] =>
  positions.filter((p) => toNumber(p.qty) !== 0);

/**
 * Filled orders → the open positions they still hold. Not a symbol lookup:
 * an MT account hedges, so two BUY 0.01 EURUSD orders are two positions.
 * Two passes, strongest evidence first — by id (on MT the broker's order id
 * IS the position id), then by symbol, newest order first. Each position is
 * claimed once, so N open positions mark exactly N rows.
 */
export const linkOpenPositions = (
  orders: readonly BrokerOrder[],
  positions: readonly BrokerPosition[],
): Map<string, BrokerPosition> => {
  const linked = new Map<string, BrokerPosition>();
  const filled = orders.filter((o) => /FILLED/.test(o.status));
  const unclaimed = [...positions];
  const claim = (o: BrokerOrder, i: number): void => {
    const [p] = unclaimed.splice(i, 1);
    if (p) linked.set(orderRowKey(o), p);
  };
  for (const o of filled) {
    const i = unclaimed.findIndex((p) => !!p.securityId && p.securityId === String(o.orderId ?? ''));
    if (i > -1) claim(o, i);
  }
  for (const o of filled) {
    if (linked.has(orderRowKey(o))) continue;
    const i = unclaimed.findIndex((p) => p.symbol === o.symbol);
    if (i > -1) claim(o, i);
  }
  return linked;
};

/** Cancel acts on OUR id; an order opened in the broker's own terminal has none, so it cannot be cancelled here. */
export const canCancel = (o: Pick<BrokerOrder, 'status' | 'clientOrderId'>): boolean =>
  !isTerminal(o.status) && !!o.clientOrderId;

/** A close is irreversible and costs the spread — confirmed first, naming side, size and symbol. */
export const closeConfirmText = (p: Pick<BrokerPosition, 'side' | 'qty' | 'symbol'>): string =>
  `Close your ${p.side === 'BUY' ? 'LONG' : 'SHORT'} ${p.qty} ${p.symbol} position at market?`;

// ── Live events ──────────────────────────────────────────────────────────

/** Only fills and rejections speak (Broker.jsx). */
export const orderEventToast = (o: BrokerOrder): { tone: 'accent' | 'down'; title: string } | null => {
  if (o.status === 'FILLED') {
    const qty = toNumber(o.filledQty) > 0 ? o.filledQty : o.qty;
    return { tone: 'accent', title: `Filled: ${o.side} ${qty} ${o.symbol}` };
  }
  if (o.status === 'REJECTED') {
    return { tone: 'down', title: `Rejected: ${o.symbol} — ${o.statusMessage || 'broker rejected'}` };
  }
  return null;
};

export const streamFailedText = (broker: string | null): string =>
  `${broker || 'Broker'} live feed disconnected — reconnect your token.`;

// ── Portfolio refresh cadence (BrokerPortfolio.jsx) ──────────────────────

/**
 * The full summary is three broker calls. Slower than it could be on purpose:
 * the server caches funds 5s and positions 3s to protect the broker's rate
 * limit, and a MetaApi connection is billed.
 */
export const PORTFOLIO_POLL_MS = 8000;
/** Positions alone — the P&L being watched — at the server's own cache TTL. */
export const POSITIONS_POLL_MS = 3000;
/**
 * A stream is live while it has spoken this recently; the positions poll
 * stands down meanwhile. A stream that dies quietly hands the job back.
 */
export const STREAM_FRESH_MS = POSITIONS_POLL_MS * 4;

export const sumPositionsPnl = (positions: readonly Pick<BrokerPosition, 'pnl'>[]): number =>
  positions.reduce((sum, p) => sum + toNumber(p.pnl), 0);

/**
 * The headline Total P&L between summaries: the server's total with the
 * positions' share as it stood then swapped for their share now — so the
 * headline never quotes an 8-second-old number while the rows under it move.
 */
export const headlinePnl = (
  summaryTotalPnl: string,
  positionsPnlAtSummary: number,
  positionsNow: readonly Pick<BrokerPosition, 'pnl'>[],
): number => toNumber(summaryTotalPnl) - positionsPnlAtSummary + sumPositionsPnl(positionsNow);
