/**
 * Normalized response contracts.
 *
 * These builders are the ONLY way a value leaves an adapter. Each one emits a
 * fixed, declared set of keys — anything the broker sent that isn't in the
 * contract is dropped, which is what makes "never expose a broker-specific
 * response to the frontend" structurally true rather than a code-review rule.
 *
 * The broker's raw payload is still attached, but under a Symbol:
 * `JSON.stringify` and object spread both ignore Symbol keys, so it can never
 * leak through an HTTP response — while `getRaw(obj)` still lets the audit
 * layer persist it for support/debugging.
 */

const RAW = Symbol('brokerRawPayload');

const attachRaw = (obj, raw) => {
  if (raw !== undefined) Object.defineProperty(obj, RAW, { value: raw, enumerable: false });
  return obj;
};

const getRaw = (obj) => (obj && obj[RAW] !== undefined ? obj[RAW] : null);

// ── Coercion helpers ────────────────────────────────────────────────
// Broker JSON is inconsistent: numbers arrive as strings, missing fields as
// null/''/'NA'. Normalizing here means downstream code never guards types.
const num = (v, fallback = 0) => {
  if (v === null || v === undefined || v === '' || v === 'NA') return fallback;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : fallback;
};

const str = (v, fallback = null) => {
  if (v === null || v === undefined) return fallback;
  const s = String(v).trim();
  return s === '' ? fallback : s;
};

const upper = (v, fallback = null) => {
  const s = str(v, null);
  return s === null ? fallback : s.toUpperCase();
};

const iso = (v) => {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

/**
 * A protective level (stop loss / take profit), or null when there isn't one.
 *
 * The one number in this file that must stay NULLABLE. Brokers report an unset
 * stop as 0 (MT does), as an absent key, or as '' — and `num()` flattens all
 * three to 0, which a Stop Loss column renders as a real stop sitting at zero.
 * Only a finite, positive price is a stop; everything else is "no stop", and
 * null is the only value that says so without inventing a level.
 *
 * Deliberately the same rule as brokerExecution._protectivePrice, which decides
 * what may be SENT — so what we display and what we transmit cannot disagree
 * about what counts as a stop.
 */
const protective = (v) => {
  const n = num(v, 0);
  return n > 0 ? n : null;
};

/**
 * Order acknowledgement — the required contract for placeOrder / modifyOrder /
 * cancelOrder:
 *   { success, broker, orderId, status, message }
 *
 * `clientOrderId` and `timestamp` are OURS (not broker-specific) and are
 * included so the frontend can correlate an ack with the order it submitted
 * and with subsequent websocket updates.
 */
const orderAck = ({ success = true, broker, orderId, clientOrderId = null, status, message = null, raw } = {}) =>
  attachRaw({
    success: !!success,
    broker: upper(broker),
    orderId: str(orderId),
    clientOrderId: str(clientOrderId),
    status: upper(status),
    message: str(message, success ? 'Order submitted' : 'Order failed'),
    timestamp: new Date().toISOString(),
  }, raw);

/**
 * Normalized position:
 *   { symbol, exchange, side, qty, averagePrice, pnl, product }
 * Extra fields below are additive and broker-neutral (every Indian broker
 * reports them); nothing here is Dhan-shaped.
 */
const position = ({
  symbol, exchange, side, qty, averagePrice, pnl, product,
  securityId, lastPrice, realizedPnl, unrealizedPnl, buyQty, sellQty, multiplier,
  stopLoss, takeProfit, raw,
} = {}) =>
  attachRaw({
    symbol: upper(symbol),
    exchange: upper(exchange),
    side: upper(side),                  // BUY (long) | SELL (short) | FLAT
    qty: num(qty),
    averagePrice: num(averagePrice),
    pnl: num(pnl),
    product: upper(product),
    // additive, broker-neutral
    securityId: str(securityId),
    lastPrice: num(lastPrice),
    realizedPnl: num(realizedPnl),
    unrealizedPnl: num(unrealizedPnl),
    buyQty: num(buyQty),
    sellQty: num(sellQty),
    multiplier: num(multiplier, 1),
    // The protection the BROKER is holding against this position right now.
    // Carried because its absence is indistinguishable on screen from having no
    // stop at all: a trader reading "S/L —" on a position that IS protected may
    // set a second stop, or close in panic believing they are naked. An adapter
    // whose venue has no such concept simply passes nothing and gets null.
    stopLoss: protective(stopLoss),
    takeProfit: protective(takeProfit),
  }, raw);

/**
 * Normalized holding:
 *   { symbol, quantity, averagePrice, currentPrice, pnl }
 */
const holding = ({
  symbol, quantity, averagePrice, currentPrice, pnl,
  exchange, isin, securityId, availableQty, collateralQty, t1Qty, investedValue, currentValue, pnlPercent, raw,
} = {}) => {
  const invested = investedValue != null ? num(investedValue) : num(quantity) * num(averagePrice);
  const current = currentValue != null ? num(currentValue) : num(quantity) * num(currentPrice);
  const profit = pnl != null ? num(pnl) : current - invested;
  return attachRaw({
    symbol: upper(symbol),
    quantity: num(quantity),
    averagePrice: num(averagePrice),
    currentPrice: num(currentPrice),
    pnl: profit,
    // additive, broker-neutral
    exchange: upper(exchange),
    isin: str(isin),
    securityId: str(securityId),
    availableQty: num(availableQty, num(quantity)),
    collateralQty: num(collateralQty),
    t1Qty: num(t1Qty),
    investedValue: invested,
    currentValue: current,
    pnlPercent: pnlPercent != null ? num(pnlPercent) : (invested ? +((profit / invested) * 100).toFixed(4) : 0),
  }, raw);
};

/**
 * Normalized funds:
 *   { availableCash, utilizedMargin, totalBalance }
 */
const funds = ({
  availableCash, utilizedMargin, totalBalance,
  openingBalance, collateral, withdrawableBalance, realizedPnl, unrealizedPnl, exposureMargin, spanMargin, currency,
  tradeAllowed, raw,
} = {}) =>
  attachRaw({
    availableCash: num(availableCash),
    utilizedMargin: num(utilizedMargin),
    totalBalance: num(totalBalance),
    // additive, broker-neutral
    openingBalance: num(openingBalance),
    collateral: num(collateral),
    withdrawableBalance: num(withdrawableBalance),
    realizedPnl: num(realizedPnl),
    unrealizedPnl: num(unrealizedPnl),
    exposureMargin: num(exposureMargin),
    spanMargin: num(spanMargin),
    currency: upper(currency, 'INR'),
    // Whether the BROKER currently lets this account trade at all. A broker
    // that disables trading (low balance, verification, a manual restriction)
    // still answers every read normally, so the account looks perfectly
    // healthy right up until an order is rejected. Carrying the flag means the
    // screen can say so first. Unknown is treated as allowed — only an
    // explicit false is a restriction, never an absent field.
    tradeAllowed: tradeAllowed !== false,
  }, raw);

/**
 * Normalized order (order book row / order status).
 */
const order = ({
  orderId, clientOrderId, exchangeOrderId, symbol, exchange, side, qty, filledQty, pendingQty,
  price, triggerPrice, averagePrice, orderType, productType, validity, status, statusMessage,
  securityId, createdAt, updatedAt, stopLoss, takeProfit, raw,
} = {}) =>
  attachRaw({
    orderId: str(orderId),
    clientOrderId: str(clientOrderId),
    exchangeOrderId: str(exchangeOrderId),
    symbol: upper(symbol),
    exchange: upper(exchange),
    side: upper(side),
    qty: num(qty),
    filledQty: num(filledQty),
    pendingQty: pendingQty != null ? num(pendingQty) : Math.max(0, num(qty) - num(filledQty)),
    price: num(price),
    triggerPrice: num(triggerPrice),
    averagePrice: num(averagePrice),
    orderType: upper(orderType),
    productType: upper(productType),
    validity: upper(validity),
    status: upper(status),              // platform lifecycle status
    statusMessage: str(statusMessage),
    securityId: str(securityId),
    createdAt: iso(createdAt),
    updatedAt: iso(updatedAt),
    // The levels the broker is holding for this WORKING order. Same reason as
    // on a position, plus one more: these are what order reconciliation diffs
    // against our stored row, so a stop the user changed at the broker stops
    // being a number we display forever and can never correct.
    stopLoss: protective(stopLoss),
    takeProfit: protective(takeProfit),
  }, raw);

/**
 * Normalized trade / execution (history rows).
 */
const trade = ({
  tradeId, orderId, clientOrderId, exchangeOrderId, symbol, exchange, side, qty, price,
  productType, tradedAt, charges, securityId, raw,
} = {}) =>
  attachRaw({
    tradeId: str(tradeId),
    orderId: str(orderId),
    clientOrderId: str(clientOrderId),
    exchangeOrderId: str(exchangeOrderId),
    symbol: upper(symbol),
    exchange: upper(exchange),
    side: upper(side),
    qty: num(qty),
    price: num(price),
    value: num(qty) * num(price),
    productType: upper(productType),
    charges: num(charges),
    securityId: str(securityId),
    tradedAt: iso(tradedAt),
  }, raw);

/**
 * Normalized quote. Depth is optional — brokers that only expose LTP simply
 * return zeros for the rest, so the frontend never has to feature-detect.
 */
const quote = ({
  symbol, exchange, lastPrice, open, high, low, close, change, changePercent,
  bid, ask, volume, oi, securityId, timestamp, raw,
} = {}) => {
  const c = num(close);
  const ltp = num(lastPrice);
  return attachRaw({
    symbol: upper(symbol),
    exchange: upper(exchange),
    lastPrice: ltp,
    open: num(open),
    high: num(high),
    low: num(low),
    close: c,
    change: change != null ? num(change) : +(ltp - c).toFixed(4),
    changePercent: changePercent != null ? num(changePercent) : (c ? +(((ltp - c) / c) * 100).toFixed(4) : 0),
    bid: num(bid),
    ask: num(ask),
    volume: num(volume),
    oi: num(oi),
    securityId: str(securityId),
    timestamp: iso(timestamp) || new Date().toISOString(),
  }, raw);
};

/**
 * Normalized market status per exchange segment.
 */
const marketStatus = ({ exchange, state, isOpen, opensAt, closesAt, reason, timezone, raw } = {}) =>
  attachRaw({
    exchange: upper(exchange),
    state: upper(state),                // OPEN | PRE_OPEN | CLOSED | HOLIDAY | WEEKEND
    isOpen: !!isOpen,
    opensAt: str(opensAt),
    closesAt: str(closesAt),
    reason: str(reason),
    timezone: str(timezone, 'Asia/Kolkata'),
    timestamp: new Date().toISOString(),
  }, raw);

/**
 * Normalized OHLC candle (used by the market-data abstraction, NOT by the
 * existing TradingView chart pipeline — charts stay on their own feed).
 */
const candle = ({ time, open, high, low, close, volume, oi } = {}) => ({
  time: typeof time === 'number' ? time : Math.floor(new Date(time).getTime() / 1000),
  open: num(open),
  high: num(high),
  low: num(low),
  close: num(close),
  volume: num(volume),
  oi: num(oi),
});

module.exports = {
  RAW,
  getRaw,
  attachRaw,
  orderAck,
  position,
  holding,
  funds,
  order,
  trade,
  quote,
  marketStatus,
  candle,
  // coercion helpers reused by adapters
  // `protective` is exported so the services that COMPARE a stored level with
  // the broker's (order reconciliation) apply the identical rule — a second
  // copy of "what counts as a stop" is how the two drift apart.
  coerce: { num, str, upper, iso, protective },
};
