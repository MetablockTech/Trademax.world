/**
 * Groww ⇄ platform translation.
 *
 * Groww is the friendliest of the Indian APIs: snake_case JSON, plain ticker
 * symbols, no numeric tokens. The one thing it needs that the others do not is
 * an explicit `segment` ('CASH' | 'FNO') alongside the exchange, which is
 * derived from the exchange here so callers never supply it.
 */
const cfg = require('./config');
const normalize = require('../base/normalize');
const { BrokerError } = require('../base/BrokerError');
const { ORDER_SIDE, ORDER_TYPE, PRODUCT_TYPE, VALIDITY, ORDER_STATUS } = require('../constants');

const BROKER = 'GROWW';
const n = normalize.coerce.num;
const s = normalize.coerce.str;

const DERIVATIVE_EXCHANGES = ['NFO', 'BFO', 'MCX', 'CDS', 'BCD'];
const isDerivative = (ex) => DERIVATIVE_EXCHANGES.includes(String(ex || '').toUpperCase());

/** Our exchange label → the Groww `exchange` + `segment` pair. */
function toVenue(ex, broker = BROKER) {
  const e = String(ex || 'NSE').toUpperCase();
  const exchange = cfg.EXCHANGE[e];
  const segment = cfg.SEGMENT[e];
  if (!exchange || !segment) {
    throw BrokerError.validation(`Groww does not support the "${ex}" exchange.`, { exchange: ex }, broker);
  }
  return { exchange, segment };
}

/**
 * Groww reports only `exchange` + `segment` on a row, so a derivatives row on
 * NSE maps back to NFO rather than NSE — otherwise an option position would
 * render as a cash holding.
 */
function fromVenue(exchange, segment) {
  const ex = String(exchange || '').toUpperCase();
  const seg = String(segment || '').toUpperCase();
  if (seg === 'FNO') return ex === 'BSE' ? 'BFO' : ex === 'MCX' ? 'MCX' : 'NFO';
  if (seg === 'CURRENCY') return ex === 'BSE' ? 'BCD' : 'CDS';
  return ex || null;
}

const toTransactionType = (side) =>
  (String(side).toUpperCase() === ORDER_SIDE.SELL ? cfg.TRANSACTION_TYPE.SELL : cfg.TRANSACTION_TYPE.BUY);
const fromTransactionType = (t) => (String(t || '').toUpperCase() === 'SELL' ? ORDER_SIDE.SELL : ORDER_SIDE.BUY);

// ── Product ─────────────────────────────────────────────────────────
const PRODUCT_FROM = { CNC: PRODUCT_TYPE.DELIVERY, MIS: PRODUCT_TYPE.INTRADAY, NRML: PRODUCT_TYPE.MARGIN };
function toProduct(p, exchange, broker = BROKER) {
  const key = String(p || '').toUpperCase();
  if (key === PRODUCT_TYPE.INTRADAY) return cfg.PRODUCT.MIS;
  if (key === PRODUCT_TYPE.MARGIN) return cfg.PRODUCT.NRML;
  if (key === PRODUCT_TYPE.DELIVERY) {
    // CNC is cash-only; F&O carry-forward is NRML.
    return isDerivative(exchange) ? cfg.PRODUCT.NRML : cfg.PRODUCT.CNC;
  }
  throw BrokerError.validation(
    `Groww does not offer the "${p}" product type through its API.`,
    { product: p },
    broker
  );
}
const fromProduct = (p) => PRODUCT_FROM[String(p || '').toUpperCase()] || null;

// ── Order type ──────────────────────────────────────────────────────
const ORDER_TYPE_TO = {
  [ORDER_TYPE.MARKET]: cfg.ORDER_TYPE.MARKET,
  [ORDER_TYPE.LIMIT]: cfg.ORDER_TYPE.LIMIT,
  [ORDER_TYPE.SL]: cfg.ORDER_TYPE.SL,
  [ORDER_TYPE.SL_M]: cfg.ORDER_TYPE.SL_M,
};
const ORDER_TYPE_FROM = { MARKET: ORDER_TYPE.MARKET, LIMIT: ORDER_TYPE.LIMIT, SL: ORDER_TYPE.SL, SL_M: ORDER_TYPE.SL_M };
function toOrderType(t, broker = BROKER) {
  const v = ORDER_TYPE_TO[String(t || '').toUpperCase()];
  if (!v) throw BrokerError.validation(`Groww does not support the "${t}" order type.`, { orderType: t }, broker);
  return v;
}
const fromOrderType = (t) => ORDER_TYPE_FROM[String(t || '').toUpperCase()] || null;

const toValidity = (v) => (String(v || '').toUpperCase() === VALIDITY.IOC ? cfg.VALIDITY.IOC : cfg.VALIDITY.DAY);
const fromValidity = (v) => (String(v || '').toUpperCase() === 'IOC' ? VALIDITY.IOC : VALIDITY.DAY);

// ── Status ──────────────────────────────────────────────────────────
const STATUS_FROM = {
  NEW: ORDER_STATUS.BROKER_ACCEPTED,
  ACKED: ORDER_STATUS.BROKER_ACCEPTED,
  APPROVED: ORDER_STATUS.BROKER_ACCEPTED,
  TRIGGER_PENDING: ORDER_STATUS.EXCHANGE_ACCEPTED,
  OPEN: ORDER_STATUS.EXCHANGE_ACCEPTED,
  MODIFICATION_REQUESTED: ORDER_STATUS.EXCHANGE_ACCEPTED,
  CANCELLATION_REQUESTED: ORDER_STATUS.EXCHANGE_ACCEPTED,
  COMPLETED: ORDER_STATUS.FILLED,
  EXECUTED: ORDER_STATUS.FILLED,
  CANCELLED: ORDER_STATUS.CANCELLED,
  REJECTED: ORDER_STATUS.REJECTED,
  FAILED: ORDER_STATUS.REJECTED,
};

/** Groww has no partial-fill status; the filled counts decide. */
function fromOrderStatus(status, { filledQty = 0, qty = 0 } = {}) {
  const mapped = STATUS_FROM[String(status || '').toUpperCase().trim()];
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
    orderId: row.groww_order_id || row.order_id,
    exchangeOrderId: row.exchange_order_id,
    clientOrderId: row.order_reference_id,
    symbol: row.trading_symbol,
    exchange: fromVenue(row.exchange, row.segment),
    side: fromTransactionType(row.transaction_type),
    qty,
    filledQty: filled,
    pendingQty: n(row.remaining_quantity, Math.max(0, qty - filled)),
    price: n(row.price),
    triggerPrice: n(row.trigger_price),
    averagePrice: n(row.average_fill_price),
    orderType: fromOrderType(row.order_type),
    productType: fromProduct(row.product),
    validity: fromValidity(row.validity),
    status: fromOrderStatus(row.order_status, { filledQty: filled, qty }),
    statusMessage: s(row.remark || row.rejection_reason),
    createdAt: row.created_at,
    updatedAt: row.exchange_time || row.created_at,
    raw: row,
  });
}

function toPosition(row) {
  if (!row) return null;
  // Groww reports the net as credit minus debit quantities.
  const net = row.quantity != null
    ? n(row.quantity)
    : n(row.credit_quantity) - n(row.debit_quantity);
  const side = net > 0 ? ORDER_SIDE.BUY : net < 0 ? ORDER_SIDE.SELL : 'FLAT';
  return normalize.position({
    symbol: row.trading_symbol,
    exchange: fromVenue(row.exchange, row.segment),
    side,
    qty: Math.abs(net),
    averagePrice: n(row.net_price ?? row.average_price),
    pnl: n(row.pnl ?? row.net_pnl),
    product: fromProduct(row.product),
    lastPrice: n(row.last_price ?? row.ltp),
    buyQty: n(row.credit_quantity ?? row.buy_quantity),
    sellQty: n(row.debit_quantity ?? row.sell_quantity),
    raw: row,
  });
}

function toHolding(row) {
  if (!row) return null;
  const qty = n(row.quantity);
  const avg = n(row.average_price);
  const ltp = n(row.last_price ?? row.ltp);
  return normalize.holding({
    symbol: row.trading_symbol,
    quantity: qty,
    averagePrice: avg,
    currentPrice: ltp,
    pnl: ltp ? (ltp - avg) * qty : 0,
    exchange: fromVenue(row.exchange, row.segment),
    isin: s(row.isin),
    availableQty: n(row.demat_free_quantity, qty),
    t1Qty: n(row.t1_quantity),
    collateralQty: n(row.pledge_quantity),
    raw: row,
  });
}

function toFunds(data) {
  const d = data || {};
  const eq = d.equity_margin_details || {};
  const fo = d.fno_margin_details || {};
  const available = d.clear_cash != null
    ? n(d.clear_cash)
    : n(eq.net_margin_available) + n(fo.net_margin_available);
  const used = n(d.net_margin_used ?? (n(eq.margin_used) + n(fo.margin_used)));
  return normalize.funds({
    availableCash: available,
    utilizedMargin: used,
    totalBalance: available + used,
    collateral: n(d.collateral_used ?? d.collateral_available),
    withdrawableBalance: n(d.clear_cash ?? available),
    spanMargin: n(fo.span_margin_required),
    exposureMargin: n(fo.exposure_margin_required),
    currency: 'INR',
    raw: d,
  });
}

function toTrade(row) {
  if (!row) return null;
  return normalize.trade({
    tradeId: row.trade_id,
    orderId: row.groww_order_id || row.order_id,
    exchangeOrderId: row.exchange_order_id,
    clientOrderId: s(row.order_reference_id),
    symbol: row.trading_symbol,
    exchange: fromVenue(row.exchange, row.segment),
    side: fromTransactionType(row.transaction_type),
    qty: n(row.quantity),
    price: n(row.price),
    productType: fromProduct(row.product),
    tradedAt: row.trade_date_time || row.exchange_time,
    raw: row,
  });
}

function toQuote(row) {
  if (!row) return null;
  const ohlc = row.ohlc || {};
  return normalize.quote({
    symbol: row.trading_symbol || row.symbol,
    exchange: fromVenue(row.exchange, row.segment),
    lastPrice: n(row.last_price),
    open: n(ohlc.open),
    high: n(ohlc.high),
    low: n(ohlc.low),
    close: n(ohlc.close ?? row.previous_close),
    change: n(row.day_change),
    changePercent: n(row.day_change_perc),
    bid: n(row.bid_price),
    ask: n(row.offer_price),
    volume: n(row.volume),
    oi: n(row.open_interest),
    timestamp: row.last_trade_time,
    raw: row,
  });
}

// ── Request builders ────────────────────────────────────────────────
function toPlaceOrderBody(req) {
  const { exchange, segment } = toVenue(req.exchange);
  const orderType = toOrderType(req.orderType);
  const needsPrice = orderType === cfg.ORDER_TYPE.LIMIT || orderType === cfg.ORDER_TYPE.SL;
  const needsTrigger = orderType === cfg.ORDER_TYPE.SL || orderType === cfg.ORDER_TYPE.SL_M;

  if (needsPrice && !(n(req.price) > 0)) {
    throw BrokerError.validation(`A ${req.orderType} order needs a limit price.`, { orderType: req.orderType }, BROKER);
  }
  if (needsTrigger && !(n(req.triggerPrice) > 0)) {
    throw BrokerError.validation(`A ${req.orderType} order needs a trigger price.`, { orderType: req.orderType }, BROKER);
  }

  const body = {
    trading_symbol: String(req.symbol).toUpperCase(),
    quantity: Math.trunc(n(req.qty)),
    validity: toValidity(req.validity),
    exchange,
    segment,
    product: toProduct(req.productType, req.exchange),
    order_type: orderType,
    transaction_type: toTransactionType(req.side),
  };
  if (needsPrice) body.price = n(req.price);
  if (needsTrigger) body.trigger_price = n(req.triggerPrice);
  // Echoed back on the order, so a retry can be reconciled against the broker.
  if (req.clientOrderId) body.order_reference_id = String(req.clientOrderId).slice(0, 20);
  return body;
}

function toModifyOrderBody(req) {
  const body = { groww_order_id: String(req.orderId), segment: req.segment || 'CASH' };
  if (req.qty != null) body.quantity = Math.trunc(n(req.qty));
  if (req.price != null) body.price = n(req.price);
  if (req.triggerPrice != null) body.trigger_price = n(req.triggerPrice);
  if (req.orderType) body.order_type = toOrderType(req.orderType);
  return body;
}

module.exports = {
  toVenue, fromVenue,
  toTransactionType, fromTransactionType,
  toProduct, fromProduct,
  toOrderType, fromOrderType,
  toValidity, fromValidity,
  fromOrderStatus,
  toOrder, toPosition, toHolding, toFunds, toTrade, toQuote,
  toPlaceOrderBody, toModifyOrderBody,
  isDerivative,
};
