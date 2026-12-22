/**
 * Zerodha (Kite) ⇄ platform translation. Kite orders reference tradingsymbol +
 * exchange directly (no numeric token), so there's no securityId to resolve.
 */
const cfg = require('./config');
const normalize = require('../base/normalize');
const { BrokerError } = require('../base/BrokerError');
const { ORDER_SIDE, ORDER_TYPE, PRODUCT_TYPE, VALIDITY, ORDER_STATUS } = require('../constants');

const BROKER = 'ZERODHA';
const n = normalize.coerce.num;
const s = normalize.coerce.str;

const toExchange = (ex) => {
  const e = String(ex || '').toUpperCase();
  if (cfg.EXCHANGE[e]) return e;
  throw BrokerError.validation(`Zerodha does not support the "${ex}" exchange.`, { exchange: ex }, BROKER);
};
const fromExchange = (ex) => String(ex || '').toUpperCase() || null;

const toTransactionType = (side) => (String(side).toUpperCase() === ORDER_SIDE.SELL ? 'SELL' : 'BUY');
const fromTransactionType = (t) => (String(t || '').toUpperCase() === 'SELL' ? ORDER_SIDE.SELL : ORDER_SIDE.BUY);

const PRODUCT_TO = {
  [PRODUCT_TYPE.DELIVERY]: cfg.PRODUCT.CNC,
  [PRODUCT_TYPE.INTRADAY]: cfg.PRODUCT.MIS,
  [PRODUCT_TYPE.MARGIN]: cfg.PRODUCT.NRML,
  [PRODUCT_TYPE.MTF]: cfg.PRODUCT.MTF,
  [PRODUCT_TYPE.CO]: cfg.PRODUCT.CO,
  [PRODUCT_TYPE.BO]: cfg.PRODUCT.BO,
};
const PRODUCT_FROM = { CNC: PRODUCT_TYPE.DELIVERY, MIS: PRODUCT_TYPE.INTRADAY, NRML: PRODUCT_TYPE.MARGIN, MTF: PRODUCT_TYPE.MTF, CO: PRODUCT_TYPE.CO, BO: PRODUCT_TYPE.BO };
function toProduct(p, exchange) {
  // F&O can't be CNC; default a cash-style product to NRML there.
  const isFO = ['NFO', 'BFO', 'MCX', 'CDS', 'BCD'].includes(String(exchange).toUpperCase());
  if (isFO && p === PRODUCT_TYPE.DELIVERY) return cfg.PRODUCT.NRML;
  const v = PRODUCT_TO[String(p || '').toUpperCase()];
  if (!v) throw BrokerError.validation(`Zerodha does not support the "${p}" product type.`, { product: p }, BROKER);
  return v;
}
const fromProduct = (p) => PRODUCT_FROM[String(p || '').toUpperCase()] || null;

const ORDER_TYPE_TO = { [ORDER_TYPE.MARKET]: cfg.ORDER_TYPE.MARKET, [ORDER_TYPE.LIMIT]: cfg.ORDER_TYPE.LIMIT, [ORDER_TYPE.SL]: cfg.ORDER_TYPE.SL, [ORDER_TYPE.SL_M]: cfg.ORDER_TYPE.SL_M };
const ORDER_TYPE_FROM = { MARKET: ORDER_TYPE.MARKET, LIMIT: ORDER_TYPE.LIMIT, SL: ORDER_TYPE.SL, 'SL-M': ORDER_TYPE.SL_M };
function toOrderType(t) {
  const v = ORDER_TYPE_TO[String(t || '').toUpperCase()];
  if (!v) throw BrokerError.validation(`Zerodha does not support the "${t}" order type.`, { orderType: t }, BROKER);
  return v;
}
const fromOrderType = (t) => ORDER_TYPE_FROM[String(t || '').toUpperCase()] || null;

const toValidity = (v) => (String(v || '').toUpperCase() === VALIDITY.IOC ? cfg.VALIDITY.IOC : cfg.VALIDITY.DAY);
const fromValidity = (v) => (String(v || '').toUpperCase() === 'IOC' ? VALIDITY.IOC : VALIDITY.DAY);

function fromOrderStatus(status) {
  const st = String(status || '').toUpperCase();
  if (st === 'COMPLETE') return ORDER_STATUS.FILLED;
  if (st.includes('PARTIAL')) return ORDER_STATUS.PARTIALLY_FILLED;
  if (st === 'REJECTED') return ORDER_STATUS.REJECTED;
  if (st === 'CANCELLED') return ORDER_STATUS.CANCELLED;
  if (st === 'OPEN' || st.includes('TRIGGER PENDING') || st.includes('MODIFY') || st.includes('AMO REQ RECEIVED')) return ORDER_STATUS.EXCHANGE_ACCEPTED;
  if (st.includes('PUT ORDER REQ RECEIVED') || st.includes('VALIDATION PENDING')) return ORDER_STATUS.BROKER_ACCEPTED;
  return ORDER_STATUS.BROKER_ACCEPTED;
}

// ── Row normalizers ──
function toOrder(row) {
  if (!row) return null;
  return normalize.order({
    orderId: row.order_id, exchangeOrderId: row.exchange_order_id, clientOrderId: row.tag,
    symbol: row.tradingsymbol, exchange: fromExchange(row.exchange), side: fromTransactionType(row.transaction_type),
    qty: n(row.quantity), filledQty: n(row.filled_quantity), pendingQty: n(row.pending_quantity),
    price: n(row.price), triggerPrice: n(row.trigger_price), averagePrice: n(row.average_price),
    orderType: fromOrderType(row.order_type), productType: fromProduct(row.product), validity: fromValidity(row.validity),
    status: fromOrderStatus(row.status), statusMessage: s(row.status_message), securityId: s(row.instrument_token),
    createdAt: row.order_timestamp, updatedAt: row.exchange_update_timestamp || row.order_timestamp, raw: row,
  });
}

function toPosition(row) {
  if (!row) return null;
  const net = n(row.quantity);
  const side = net > 0 ? ORDER_SIDE.BUY : net < 0 ? ORDER_SIDE.SELL : 'FLAT';
  return normalize.position({
    symbol: row.tradingsymbol, exchange: fromExchange(row.exchange), side, qty: Math.abs(net),
    averagePrice: n(row.average_price), pnl: n(row.pnl), product: fromProduct(row.product),
    securityId: s(row.instrument_token), lastPrice: n(row.last_price), realizedPnl: n(row.realised), unrealizedPnl: n(row.unrealised),
    buyQty: n(row.buy_quantity), sellQty: n(row.sell_quantity), multiplier: n(row.multiplier, 1), raw: row,
  });
}

function toHolding(row) {
  if (!row) return null;
  const qty = n(row.quantity) + n(row.t1_quantity);
  const avg = n(row.average_price);
  const ltp = n(row.last_price);
  return normalize.holding({
    symbol: row.tradingsymbol, quantity: qty, averagePrice: avg, currentPrice: ltp,
    pnl: n(row.pnl) || (ltp ? (ltp - avg) * qty : 0), exchange: fromExchange(row.exchange), isin: s(row.isin),
    securityId: s(row.instrument_token), t1Qty: n(row.t1_quantity), collateralQty: n(row.collateral_quantity), raw: row,
  });
}

function toFunds(margins) {
  // /user/margins → { equity: {...}, commodity: {...} }. Use equity as the headline.
  const eq = (margins && (margins.equity || margins)) || {};
  const avail = eq.available || {};
  const util = eq.utilised || {};
  return normalize.funds({
    availableCash: n(avail.live_balance ?? avail.cash), utilizedMargin: n(util.debits ?? eq.utilised?.debits),
    totalBalance: n(eq.net), withdrawableBalance: n(avail.cash), collateral: n(avail.collateral),
    realizedPnl: n(util.m2m_realised), unrealizedPnl: n(util.m2m_unrealised), currency: 'INR', raw: margins,
  });
}

function toTrade(row) {
  if (!row) return null;
  return normalize.trade({
    tradeId: row.trade_id, orderId: row.order_id, exchangeOrderId: row.exchange_order_id, symbol: row.tradingsymbol,
    exchange: fromExchange(row.exchange), side: fromTransactionType(row.transaction_type), qty: n(row.quantity), price: n(row.average_price || row.price),
    productType: fromProduct(row.product), securityId: s(row.instrument_token), tradedAt: row.fill_timestamp || row.exchange_timestamp, raw: row,
  });
}

/** Kite place-order form body (x-www-form-urlencoded). Uses tradingsymbol+exchange. */
function toPlaceOrderParams(req) {
  const exchange = toExchange(req.exchange);
  const params = {
    tradingsymbol: String(req.symbol).toUpperCase(),
    exchange,
    transaction_type: toTransactionType(req.side),
    order_type: toOrderType(req.orderType),
    quantity: String(Math.trunc(n(req.qty))),
    product: toProduct(req.productType, exchange),
    validity: toValidity(req.validity),
  };
  if (n(req.price) > 0) params.price = String(n(req.price));
  if (n(req.triggerPrice) > 0) params.trigger_price = String(n(req.triggerPrice));
  if (n(req.disclosedQty) > 0) params.disclosed_quantity = String(Math.trunc(n(req.disclosedQty)));
  if (req.clientOrderId) params.tag = String(req.clientOrderId).slice(0, 20);
  return params;
}

function toModifyOrderParams(req) {
  const params = {};
  if (req.qty != null) params.quantity = String(Math.trunc(n(req.qty)));
  if (req.price != null) params.price = String(n(req.price));
  if (req.triggerPrice != null) params.trigger_price = String(n(req.triggerPrice));
  if (req.orderType) params.order_type = toOrderType(req.orderType);
  if (req.validity) params.validity = toValidity(req.validity);
  return params;
}

module.exports = {
  toExchange, fromExchange, toTransactionType, fromTransactionType, toProduct, fromProduct,
  toOrderType, fromOrderType, toValidity, fromValidity, fromOrderStatus,
  toOrder, toPosition, toHolding, toFunds, toTrade, toPlaceOrderParams, toModifyOrderParams,
};
