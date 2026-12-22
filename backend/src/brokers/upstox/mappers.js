/**
 * Upstox ⇄ platform translation (API v2).
 *
 * Upstox is snake_case JSON with single-letter products ('I'/'D'/'MTF') and an
 * `instrument_key` instead of a ticker. Nothing Upstox-shaped escapes this file.
 */
const cfg = require('./config');
const normalize = require('../base/normalize');
const resolver = require('./SymbolResolver');
const { BrokerError } = require('../base/BrokerError');
const { ORDER_SIDE, ORDER_TYPE, PRODUCT_TYPE, VALIDITY, ORDER_STATUS } = require('../constants');

const BROKER = 'UPSTOX';
const n = normalize.coerce.num;
const s = normalize.coerce.str;

const DERIVATIVE_EXCHANGES = ['NFO', 'BFO', 'MCX', 'CDS', 'BCD'];
const isDerivative = (ex) => DERIVATIVE_EXCHANGES.includes(String(ex || '').toUpperCase());

// ── Side ────────────────────────────────────────────────────────────
const toTransactionType = (side) =>
  (String(side).toUpperCase() === ORDER_SIDE.SELL ? cfg.TRANSACTION_TYPE.SELL : cfg.TRANSACTION_TYPE.BUY);
const fromTransactionType = (t) =>
  (String(t || '').toUpperCase() === 'SELL' ? ORDER_SIDE.SELL : ORDER_SIDE.BUY);

// ── Product ─────────────────────────────────────────────────────────
const PRODUCT_FROM = { I: PRODUCT_TYPE.INTRADAY, D: PRODUCT_TYPE.DELIVERY, MTF: PRODUCT_TYPE.MTF };

/**
 * Upstox has no separate NRML product: F&O carry-forward IS 'D'. So MARGIN maps
 * to 'D' too, and a DELIVERY on a derivatives segment means the same thing.
 * CO/BO are not offered on the v2 place-order endpoint — rejected rather than
 * silently downgraded to a plain intraday order.
 */
function toProduct(p, broker = BROKER) {
  const key = String(p || '').toUpperCase();
  if (key === PRODUCT_TYPE.INTRADAY) return cfg.PRODUCT.INTRADAY;
  if (key === PRODUCT_TYPE.DELIVERY || key === PRODUCT_TYPE.MARGIN) return cfg.PRODUCT.DELIVERY;
  if (key === PRODUCT_TYPE.MTF) return cfg.PRODUCT.MTF;
  if (key === PRODUCT_TYPE.CO || key === PRODUCT_TYPE.BO) {
    throw BrokerError.validation(`Upstox does not offer ${key} orders through its v2 API.`, { product: p }, broker);
  }
  throw BrokerError.validation(`Upstox does not support the "${p}" product type.`, { product: p }, broker);
}
const fromProduct = (p) => PRODUCT_FROM[String(p || '').toUpperCase()] || null;

// ── Order type ──────────────────────────────────────────────────────
const ORDER_TYPE_TO = {
  [ORDER_TYPE.MARKET]: cfg.ORDER_TYPE.MARKET,
  [ORDER_TYPE.LIMIT]: cfg.ORDER_TYPE.LIMIT,
  [ORDER_TYPE.SL]: cfg.ORDER_TYPE.SL,
  [ORDER_TYPE.SL_M]: cfg.ORDER_TYPE.SL_M,
};
const ORDER_TYPE_FROM = { MARKET: ORDER_TYPE.MARKET, LIMIT: ORDER_TYPE.LIMIT, SL: ORDER_TYPE.SL, 'SL-M': ORDER_TYPE.SL_M };
function toOrderType(t, broker = BROKER) {
  const v = ORDER_TYPE_TO[String(t || '').toUpperCase()];
  if (!v) throw BrokerError.validation(`Upstox does not support the "${t}" order type.`, { orderType: t }, broker);
  return v;
}
const fromOrderType = (t) => ORDER_TYPE_FROM[String(t || '').toUpperCase()] || null;

// ── Validity ────────────────────────────────────────────────────────
const toValidity = (v) => (String(v || '').toUpperCase() === VALIDITY.IOC ? cfg.VALIDITY.IOC : cfg.VALIDITY.DAY);
const fromValidity = (v) => (String(v || '').toUpperCase() === 'IOC' ? VALIDITY.IOC : VALIDITY.DAY);

// ── Status ──────────────────────────────────────────────────────────
const STATUS_FROM = {
  'put order req received': ORDER_STATUS.BROKER_ACCEPTED,
  'validation pending': ORDER_STATUS.BROKER_ACCEPTED,
  'open pending': ORDER_STATUS.BROKER_ACCEPTED,
  'modify pending': ORDER_STATUS.EXCHANGE_ACCEPTED,
  'modify validation pending': ORDER_STATUS.EXCHANGE_ACCEPTED,
  'cancel pending': ORDER_STATUS.EXCHANGE_ACCEPTED,
  'after market order req received': ORDER_STATUS.BROKER_ACCEPTED,
  trigger_pending: ORDER_STATUS.EXCHANGE_ACCEPTED,
  open: ORDER_STATUS.EXCHANGE_ACCEPTED,
  modified: ORDER_STATUS.EXCHANGE_ACCEPTED,
  complete: ORDER_STATUS.FILLED,
  cancelled: ORDER_STATUS.CANCELLED,
  rejected: ORDER_STATUS.REJECTED,
};

/**
 * Upstox reports a partial fill as `open` with a non-zero filled_quantity —
 * there is no dedicated status — so the counts decide.
 */
function fromOrderStatus(status, { filledQty = 0, qty = 0 } = {}) {
  const mapped = STATUS_FROM[String(status || '').toLowerCase().trim()];
  if (mapped === ORDER_STATUS.EXCHANGE_ACCEPTED && filledQty > 0 && filledQty < qty) {
    return ORDER_STATUS.PARTIALLY_FILLED;
  }
  return mapped || ORDER_STATUS.BROKER_ACCEPTED;
}

// ── Row normalizers ─────────────────────────────────────────────────
function toOrder(row) {
  if (!row) return null;
  const qty = n(row.quantity);
  const filled = n(row.filled_quantity);
  return normalize.order({
    orderId: row.order_id,
    exchangeOrderId: row.exchange_order_id,
    clientOrderId: row.tag,
    symbol: row.trading_symbol || row.tradingsymbol,
    exchange: resolver.toExchangeLabel(row.exchange),
    side: fromTransactionType(row.transaction_type),
    qty,
    filledQty: filled,
    pendingQty: n(row.pending_quantity),
    price: n(row.price),
    triggerPrice: n(row.trigger_price),
    averagePrice: n(row.average_price),
    orderType: fromOrderType(row.order_type),
    productType: fromProduct(row.product),
    validity: fromValidity(row.validity),
    status: fromOrderStatus(row.status, { filledQty: filled, qty }),
    statusMessage: s(row.status_message || row.status_message_raw),
    securityId: s(row.instrument_token || row.instrument_key),
    createdAt: row.order_timestamp,
    updatedAt: row.exchange_timestamp || row.order_timestamp,
    raw: row,
  });
}

function toPosition(row) {
  if (!row) return null;
  const net = n(row.quantity);
  const side = net > 0 ? ORDER_SIDE.BUY : net < 0 ? ORDER_SIDE.SELL : 'FLAT';
  const realized = n(row.realised);
  const unrealized = n(row.unrealised);
  return normalize.position({
    symbol: row.trading_symbol || row.tradingsymbol,
    exchange: resolver.toExchangeLabel(row.exchange),
    side,
    qty: Math.abs(net),
    averagePrice: n(row.average_price),
    pnl: row.pnl != null ? n(row.pnl) : realized + unrealized,
    product: fromProduct(row.product),
    securityId: s(row.instrument_token),
    lastPrice: n(row.last_price),
    realizedPnl: realized,
    unrealizedPnl: unrealized,
    buyQty: n(row.day_buy_quantity) + n(row.overnight_buy_quantity),
    sellQty: n(row.day_sell_quantity) + n(row.overnight_sell_quantity),
    multiplier: n(row.multiplier, 1) || 1,
    raw: row,
  });
}

function toHolding(row) {
  if (!row) return null;
  const qty = n(row.quantity);
  const avg = n(row.average_price);
  const ltp = n(row.last_price);
  return normalize.holding({
    symbol: row.trading_symbol || row.tradingsymbol,
    quantity: qty,
    averagePrice: avg,
    currentPrice: ltp,
    pnl: row.pnl != null ? n(row.pnl) : (ltp ? (ltp - avg) * qty : 0),
    exchange: resolver.toExchangeLabel(row.exchange),
    isin: s(row.isin),
    securityId: s(row.instrument_token),
    collateralQty: n(row.collateral_quantity),
    t1Qty: n(row.t1_quantity),
    raw: row,
  });
}

/**
 * `/user/get-funds-and-margin` → { equity: {...}, commodity: {...} }.
 *
 * The equity segment is the headline for a stock terminal, but commodity
 * balances are real money too, so they are added in rather than dropped —
 * otherwise an MCX-only account would show ₹0 available.
 */
function toFunds(data) {
  const d = data || {};
  const eq = d.equity || d.EQUITY || {};
  const comm = d.commodity || d.COMMODITY || {};
  const available = n(eq.available_margin) + n(comm.available_margin);
  const used = n(eq.used_margin) + n(comm.used_margin);
  return normalize.funds({
    availableCash: available,
    utilizedMargin: used,
    totalBalance: available + used,
    openingBalance: n(eq.payin_amount) + n(comm.payin_amount),
    unrealizedPnl: n(eq.unrealised_mtm) + n(comm.unrealised_mtm),
    realizedPnl: n(eq.realised_mtm) + n(comm.realised_mtm),
    withdrawableBalance: available,
    currency: 'INR',
    raw: d,
  });
}

function toTrade(row) {
  if (!row) return null;
  return normalize.trade({
    tradeId: row.trade_id,
    orderId: row.order_id,
    exchangeOrderId: row.exchange_order_id,
    clientOrderId: s(row.tag),
    symbol: row.trading_symbol || row.tradingsymbol,
    exchange: resolver.toExchangeLabel(row.exchange),
    side: fromTransactionType(row.transaction_type),
    qty: n(row.quantity),
    price: n(row.average_price || row.price),
    productType: fromProduct(row.product),
    securityId: s(row.instrument_token),
    tradedAt: row.exchange_timestamp || row.order_timestamp,
    raw: row,
  });
}

function toQuote(row) {
  if (!row) return null;
  const ohlc = row.ohlc || {};
  const depth = (row.depth && row.depth.buy && row.depth.buy[0]) || {};
  const askDepth = (row.depth && row.depth.sell && row.depth.sell[0]) || {};
  return normalize.quote({
    symbol: row.symbol || row.trading_symbol,
    exchange: resolver.toExchangeLabel(row.exchange || (row.instrument_token || '').split('|')[0]),
    lastPrice: n(row.last_price),
    open: n(ohlc.open),
    high: n(ohlc.high),
    low: n(ohlc.low),
    close: n(ohlc.close),
    bid: n(depth.price),
    ask: n(askDepth.price),
    volume: n(row.volume),
    oi: n(row.oi),
    securityId: s(row.instrument_token),
    timestamp: row.last_trade_time,
    raw: row,
  });
}

// ── Request builders ────────────────────────────────────────────────
/** `/order/place` body. `instrumentKey` comes from SymbolResolver. */
function toPlaceOrderBody(req, instrumentKey) {
  const orderType = toOrderType(req.orderType);
  const needsPrice = orderType === cfg.ORDER_TYPE.LIMIT || orderType === cfg.ORDER_TYPE.SL;
  const needsTrigger = orderType === cfg.ORDER_TYPE.SL || orderType === cfg.ORDER_TYPE.SL_M;

  if (needsPrice && !(n(req.price) > 0)) {
    throw BrokerError.validation(`A ${req.orderType} order needs a limit price.`, { orderType: req.orderType }, BROKER);
  }
  if (needsTrigger && !(n(req.triggerPrice) > 0)) {
    throw BrokerError.validation(`A ${req.orderType} order needs a trigger price.`, { orderType: req.orderType }, BROKER);
  }

  return {
    quantity: Math.trunc(n(req.qty)),
    product: toProduct(req.productType),
    validity: toValidity(req.validity),
    // Upstox requires the field to be present; 0 is its "not applicable" value.
    price: needsPrice ? n(req.price) : 0,
    trigger_price: needsTrigger ? n(req.triggerPrice) : 0,
    // `tag` is echoed on the order book, so our idempotency key rides there and
    // a retry can be reconciled against what the broker already accepted.
    tag: req.clientOrderId ? String(req.clientOrderId).slice(0, 20) : undefined,
    instrument_token: instrumentKey,
    order_type: orderType,
    transaction_type: toTransactionType(req.side),
    disclosed_quantity: Math.trunc(n(req.disclosedQty)),
    is_amo: !!req.amo,
  };
}

/** `/order/modify` body — Upstox wants the target state plus the order id. */
function toModifyOrderBody(req) {
  const body = { order_id: String(req.orderId) };
  if (req.qty != null) body.quantity = Math.trunc(n(req.qty));
  if (req.price != null) body.price = n(req.price);
  if (req.triggerPrice != null) body.trigger_price = n(req.triggerPrice);
  if (req.orderType) body.order_type = toOrderType(req.orderType);
  if (req.validity) body.validity = toValidity(req.validity);
  if (req.disclosedQty != null) body.disclosed_quantity = Math.trunc(n(req.disclosedQty));
  return body;
}

module.exports = {
  toTransactionType, fromTransactionType,
  toProduct, fromProduct,
  toOrderType, fromOrderType,
  toValidity, fromValidity,
  fromOrderStatus,
  toOrder, toPosition, toHolding, toFunds, toTrade, toQuote,
  toPlaceOrderBody, toModifyOrderBody,
  isDerivative,
};
