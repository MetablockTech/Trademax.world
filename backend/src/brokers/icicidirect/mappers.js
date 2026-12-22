/**
 * ICICI Direct (Breeze) ⇄ platform translation.
 *
 * Breeze differs from every other broker here in what "product" means: it names
 * the SEGMENT (cash / margin / futures / options), not the margin bucket. So a
 * DELIVERY equity order is `cash`, the same order intraday is `margin`, and an
 * F&O order is `futures` or `options` depending on the CONTRACT — which is why
 * toProduct needs the instrument, not just the requested product type.
 *
 * Options additionally require `right`, `strike_price` and `expiry_date` on the
 * order itself; those come from the catalogue via SymbolResolver.
 */
const cfg = require('./config');
const normalize = require('../base/normalize');
const { BrokerError } = require('../base/BrokerError');
const { ORDER_SIDE, ORDER_TYPE, PRODUCT_TYPE, VALIDITY, ORDER_STATUS } = require('../constants');

const BROKER = 'ICICI_DIRECT';
const n = normalize.coerce.num;
const s = normalize.coerce.str;

const DERIVATIVE_EXCHANGES = ['NFO', 'BFO', 'MCX', 'CDS', 'BCD'];
const isDerivative = (ex) => DERIVATIVE_EXCHANGES.includes(String(ex || '').toUpperCase());

const EXCHANGE_FROM = Object.entries(cfg.EXCHANGE).reduce((acc, [ours, theirs]) => {
  acc[theirs] = ours;
  return acc;
}, {});

function toExchange(ex, broker = BROKER) {
  const e = String(ex || '').toUpperCase();
  const v = cfg.EXCHANGE[e];
  if (!v) throw BrokerError.validation(`ICICI Direct does not support the "${ex}" exchange.`, { exchange: ex }, broker);
  return v;
}
const fromExchange = (ex) => EXCHANGE_FROM[String(ex || '').toUpperCase()] || String(ex || '').toUpperCase() || null;

const toAction = (side) => (String(side).toUpperCase() === ORDER_SIDE.SELL ? cfg.ACTION.SELL : cfg.ACTION.BUY);
const fromAction = (a) => (String(a || '').toLowerCase() === 'sell' ? ORDER_SIDE.SELL : ORDER_SIDE.BUY);

/**
 * Resolve the Breeze `product`.
 *
 * @param {string} p         requested platform product type
 * @param {string} exchange  our exchange label
 * @param {object} inst      resolved instrument (needs `optionType` for options)
 */
function toProduct(p, exchange, inst = {}, broker = BROKER) {
  const key = String(p || '').toUpperCase();
  if (isDerivative(exchange)) {
    // On a derivatives segment the contract decides, not the user.
    return inst.optionType ? cfg.PRODUCT.OPTIONS : cfg.PRODUCT.FUTURES;
  }
  if (key === PRODUCT_TYPE.DELIVERY) return cfg.PRODUCT.CASH;
  if (key === PRODUCT_TYPE.INTRADAY || key === PRODUCT_TYPE.MARGIN) return cfg.PRODUCT.MARGIN;
  if (key === PRODUCT_TYPE.MTF) return cfg.PRODUCT.MTF;
  throw BrokerError.validation(
    `ICICI Direct does not offer the "${p}" product type through Breeze.`,
    { product: p },
    broker
  );
}

/** Breeze product → the closest platform product type. */
function fromProduct(p) {
  switch (String(p || '').toLowerCase()) {
    case 'cash': return PRODUCT_TYPE.DELIVERY;
    case 'margin': return PRODUCT_TYPE.INTRADAY;
    case 'mtf': return PRODUCT_TYPE.MTF;
    // A futures/options position is carry-forward margin in platform terms.
    case 'futures':
    case 'options': return PRODUCT_TYPE.MARGIN;
    default: return null;
  }
}

// ── Order type ──────────────────────────────────────────────────────
function toOrderType(t, broker = BROKER) {
  const v = cfg.ORDER_TYPE[String(t || '').toUpperCase()];
  if (!v) throw BrokerError.validation(`ICICI Direct does not support the "${t}" order type.`, { orderType: t }, broker);
  return v;
}
/**
 * Breeze has one `stoploss` order type; a stop-limit carries a price and a
 * stop-market does not, so the price tells them apart on the way back.
 */
function fromOrderType(t, price) {
  const key = String(t || '').toLowerCase();
  if (key === 'market') return ORDER_TYPE.MARKET;
  if (key === 'limit') return ORDER_TYPE.LIMIT;
  if (key === 'stoploss') return n(price) > 0 ? ORDER_TYPE.SL : ORDER_TYPE.SL_M;
  return null;
}

const toValidity = (v) => (String(v || '').toUpperCase() === VALIDITY.IOC ? cfg.VALIDITY.IOC : cfg.VALIDITY.DAY);
const fromValidity = (v) => (String(v || '').toLowerCase() === 'ioc' ? VALIDITY.IOC : VALIDITY.DAY);

/** Option type → the Breeze `right` field. */
const toRight = (optionType) => {
  const t = String(optionType || '').toUpperCase();
  if (t === 'CE' || t === 'CALL') return 'call';
  if (t === 'PE' || t === 'PUT') return 'put';
  return 'others';
};

// ── Status ──────────────────────────────────────────────────────────
function fromOrderStatus(status, { filledQty = 0, qty = 0 } = {}) {
  const st = String(status || '').toLowerCase().trim();
  if (st === 'executed' || st === 'complete') return ORDER_STATUS.FILLED;
  if (st.includes('reject')) return ORDER_STATUS.REJECTED;
  if (st.includes('cancel')) return ORDER_STATUS.CANCELLED;
  if (st.includes('expire')) return ORDER_STATUS.EXPIRED;
  if (st === 'ordered' || st === 'open' || st.includes('pending') || st === 'modified') {
    return filledQty > 0 && filledQty < qty ? ORDER_STATUS.PARTIALLY_FILLED : ORDER_STATUS.EXCHANGE_ACCEPTED;
  }
  return ORDER_STATUS.BROKER_ACCEPTED;
}

// ── Row normalizers ─────────────────────────────────────────────────
function toOrder(row) {
  if (!row) return null;
  const qty = n(row.quantity);
  const filled = n(row.executed_quantity);
  return normalize.order({
    orderId: row.order_id,
    exchangeOrderId: row.exchange_order_id,
    clientOrderId: row.user_remark,
    symbol: row.stock_code,
    exchange: fromExchange(row.exchange_code),
    side: fromAction(row.action),
    qty,
    filledQty: filled,
    pendingQty: n(row.pending_quantity, Math.max(0, qty - filled)),
    price: n(row.price),
    triggerPrice: n(row.stoploss ?? row.SLTP_price),
    averagePrice: n(row.average_price),
    orderType: fromOrderType(row.order_type, row.price),
    productType: fromProduct(row.product_type),
    validity: fromValidity(row.validity),
    status: fromOrderStatus(row.status, { filledQty: filled, qty }),
    statusMessage: s(row.message),
    createdAt: row.order_datetime,
    updatedAt: row.exchange_acknowledgement_date || row.order_datetime,
    raw: row,
  });
}

function toPosition(row) {
  if (!row) return null;
  const qty = n(row.quantity);
  // Breeze reports the side as an action rather than a signed quantity.
  const isShort = String(row.action || '').toLowerCase() === 'sell';
  const side = qty === 0 ? 'FLAT' : isShort ? ORDER_SIDE.SELL : ORDER_SIDE.BUY;
  const avg = n(row.average_price);
  const ltp = n(row.ltp ?? row.current_market_price);
  return normalize.position({
    symbol: row.stock_code,
    exchange: fromExchange(row.exchange_code),
    side,
    qty: Math.abs(qty),
    averagePrice: avg,
    pnl: row.pnl != null
      ? n(row.pnl)
      : (ltp && qty ? (isShort ? (avg - ltp) : (ltp - avg)) * Math.abs(qty) : 0),
    product: fromProduct(row.product_type),
    lastPrice: ltp,
    realizedPnl: n(row.booked_profit_loss),
    unrealizedPnl: n(row.mtm),
    multiplier: n(row.cover_quantity, 1) || 1,
    raw: row,
  });
}

function toHolding(row) {
  if (!row) return null;
  const qty = n(row.quantity);
  const avg = n(row.average_price);
  const ltp = n(row.current_market_price ?? row.ltp);
  return normalize.holding({
    symbol: row.stock_code,
    quantity: qty,
    averagePrice: avg,
    currentPrice: ltp,
    pnl: ltp ? (ltp - avg) * qty : 0,
    exchange: fromExchange(row.exchange_code || 'NSE'),
    isin: s(row.isin_code),
    raw: row,
  });
}

function toFunds(data) {
  const d = data || {};
  const available = n(d.unallocated_balance ?? d.available_margin);
  const allocatedEquity = n(d.allocated_equity);
  const allocatedFno = n(d.allocated_fno);
  const used = allocatedEquity + allocatedFno;
  return normalize.funds({
    availableCash: available,
    utilizedMargin: used,
    totalBalance: n(d.total_bank_balance) || available + used,
    openingBalance: n(d.bank_balance),
    collateral: n(d.allocated_collateral_stocks),
    withdrawableBalance: n(d.unallocated_balance ?? available),
    currency: 'INR',
    raw: d,
  });
}

function toTrade(row) {
  if (!row) return null;
  return normalize.trade({
    tradeId: row.trade_id || row.order_id,
    orderId: row.order_id,
    exchangeOrderId: row.exchange_order_id,
    clientOrderId: s(row.user_remark),
    symbol: row.stock_code,
    exchange: fromExchange(row.exchange_code),
    side: fromAction(row.action),
    qty: n(row.quantity),
    price: n(row.average_cost ?? row.price),
    productType: fromProduct(row.product_type),
    tradedAt: row.trade_date || row.order_datetime,
    raw: row,
  });
}

function toQuote(row) {
  if (!row) return null;
  return normalize.quote({
    symbol: row.stock_code,
    exchange: fromExchange(row.exchange_code),
    lastPrice: n(row.ltp),
    open: n(row.open),
    high: n(row.high),
    low: n(row.low),
    close: n(row.previous_close),
    bid: n(row.best_bid_price),
    ask: n(row.best_offer_price),
    volume: n(row.total_quantity_traded),
    timestamp: row.ltt,
    raw: row,
  });
}

// ── Request builders ────────────────────────────────────────────────
/**
 * Breeze sends every value as a STRING, and options must carry `right`,
 * `strike_price` and `expiry_date` or the contract is ambiguous.
 */
function toPlaceOrderBody(req, inst = {}) {
  const type = String(req.orderType || '').toUpperCase();
  const needsPrice = type === ORDER_TYPE.LIMIT || type === ORDER_TYPE.SL;
  const needsTrigger = type === ORDER_TYPE.SL || type === ORDER_TYPE.SL_M;

  if (needsPrice && !(n(req.price) > 0)) {
    throw BrokerError.validation(`A ${req.orderType} order needs a limit price.`, { orderType: req.orderType }, BROKER);
  }
  if (needsTrigger && !(n(req.triggerPrice) > 0)) {
    throw BrokerError.validation(`A ${req.orderType} order needs a trigger price.`, { orderType: req.orderType }, BROKER);
  }

  const product = toProduct(req.productType, req.exchange, inst);
  const isOption = product === cfg.PRODUCT.OPTIONS;
  if (isOption && !inst.expiryDate) {
    throw BrokerError.validation(
      `ICICI Direct needs the expiry date for the option "${req.symbol}". Import F&O instruments before trading them.`,
      { symbol: req.symbol },
      BROKER
    );
  }

  return {
    stock_code: String(req.symbol).toUpperCase(),
    exchange_code: toExchange(req.exchange),
    product,
    action: toAction(req.side),
    order_type: toOrderType(req.orderType),
    stoploss: needsTrigger ? String(n(req.triggerPrice)) : '',
    quantity: String(Math.trunc(n(req.qty))),
    price: needsPrice ? String(n(req.price)) : '',
    validity: toValidity(req.validity),
    validity_date: '',
    disclosed_quantity: String(Math.trunc(n(req.disclosedQty))),
    // Derivatives need the contract identity; cash orders send empty strings.
    expiry_date: inst.expiryDate ? String(inst.expiryDate) : '',
    right: isOption ? toRight(inst.optionType) : '',
    strike_price: isOption && inst.strike != null ? String(inst.strike) : '',
    user_remark: req.clientOrderId ? String(req.clientOrderId).slice(0, 20) : '',
  };
}

function toModifyOrderBody(req) {
  const body = { order_id: String(req.orderId), exchange_code: toExchange(req.exchange || 'NSE') };
  if (req.qty != null) body.quantity = String(Math.trunc(n(req.qty)));
  if (req.price != null) body.price = String(n(req.price));
  if (req.triggerPrice != null) body.stoploss = String(n(req.triggerPrice));
  if (req.orderType) body.order_type = toOrderType(req.orderType);
  if (req.validity) body.validity = toValidity(req.validity);
  if (req.disclosedQty != null) body.disclosed_quantity = String(Math.trunc(n(req.disclosedQty)));
  return body;
}

module.exports = {
  toExchange, fromExchange,
  toAction, fromAction,
  toProduct, fromProduct,
  toOrderType, fromOrderType,
  toValidity, fromValidity,
  toRight, fromOrderStatus,
  toOrder, toPosition, toHolding, toFunds, toTrade, toQuote,
  toPlaceOrderBody, toModifyOrderBody,
  isDerivative,
};
