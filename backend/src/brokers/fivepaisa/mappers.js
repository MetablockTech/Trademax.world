/**
 * 5paisa ⇄ platform translation.
 *
 * The important asymmetry: 5paisa has NO product enum. Delivery versus intraday
 * is the boolean `IsIntraday`, which means CO, BO and MTF cannot be expressed
 * at all — those are rejected rather than silently downgraded to a plain
 * intraday order, which would leave a user with an unprotected position they
 * believed was bracketed.
 */
const cfg = require('./config');
const normalize = require('../base/normalize');
const { BrokerError } = require('../base/BrokerError');
const { ORDER_SIDE, ORDER_TYPE, PRODUCT_TYPE, VALIDITY, ORDER_STATUS } = require('../constants');

const BROKER = 'FIVEPAISA';
const n = normalize.coerce.num;
const s = normalize.coerce.str;

// (Exchange, ExchangeType) → our label, for reading rows back.
const VENUE_FROM = Object.entries(cfg.VENUE).reduce((acc, [ours, v]) => {
  acc[`${v.exchange}${v.exchangeType}`] = ours;
  return acc;
}, {});

function toVenue(ex, broker = BROKER) {
  const e = String(ex || '').toUpperCase();
  const v = cfg.VENUE[e];
  if (!v) throw BrokerError.validation(`5paisa does not support the "${ex}" exchange.`, { exchange: ex }, broker);
  return v;
}
const fromVenue = (exchange, exchangeType) =>
  VENUE_FROM[`${String(exchange || '').toUpperCase()}${String(exchangeType || '').toUpperCase()}`] || null;

const toOrderSide = (side) =>
  (String(side).toUpperCase() === ORDER_SIDE.SELL ? cfg.TRANSACTION_TYPE.SELL : cfg.TRANSACTION_TYPE.BUY);
const fromOrderSide = (t) => (String(t || '').toUpperCase() === 'S' ? ORDER_SIDE.SELL : ORDER_SIDE.BUY);

/**
 * The whole 5paisa product model is one boolean. Anything that cannot be said
 * with it is refused.
 */
function toIsIntraday(p, broker = BROKER) {
  const key = String(p || '').toUpperCase();
  if (key === PRODUCT_TYPE.INTRADAY) return true;
  if (key === PRODUCT_TYPE.DELIVERY || key === PRODUCT_TYPE.MARGIN) return false;
  throw BrokerError.validation(
    `5paisa has no "${p}" product — its API only distinguishes intraday from delivery.`,
    { product: p },
    broker
  );
}
const fromIsIntraday = (v) => (v === true || v === 'true' || v === 1 ? PRODUCT_TYPE.INTRADAY : PRODUCT_TYPE.DELIVERY);

/**
 * 5paisa expresses order type through the fields present, not an enum:
 * a price of 0 is a market order, a non-zero StopLossPrice makes it a stop.
 */
function fromOrderType(price, stopLossPrice) {
  const hasTrigger = n(stopLossPrice) > 0;
  const hasPrice = n(price) > 0;
  if (hasTrigger) return hasPrice ? ORDER_TYPE.SL : ORDER_TYPE.SL_M;
  return hasPrice ? ORDER_TYPE.LIMIT : ORDER_TYPE.MARKET;
}

const toValidity = (v) => (String(v || '').toUpperCase() === VALIDITY.IOC ? cfg.VALIDITY.IOC : cfg.VALIDITY.DAY);
const fromValidity = (v) => (n(v) === cfg.VALIDITY.IOC ? VALIDITY.IOC : VALIDITY.DAY);

// ── Status ──────────────────────────────────────────────────────────
function fromOrderStatus(status, { filledQty = 0, qty = 0 } = {}) {
  const st = String(status || '').toLowerCase().trim();
  if (st.includes('fully executed') || st === 'executed' || st === 'filled') return ORDER_STATUS.FILLED;
  if (st.includes('reject')) return ORDER_STATUS.REJECTED;
  if (st.includes('cancel')) return ORDER_STATUS.CANCELLED;
  if (st.includes('expire')) return ORDER_STATUS.EXPIRED;
  if (st.includes('pending') || st.includes('modified') || st.includes('placed')) {
    return filledQty > 0 && filledQty < qty ? ORDER_STATUS.PARTIALLY_FILLED : ORDER_STATUS.EXCHANGE_ACCEPTED;
  }
  return ORDER_STATUS.BROKER_ACCEPTED;
}

/**
 * 5paisa timestamps arrive as Microsoft JSON dates: "/Date(1718162103000)/".
 * Passing that string to `new Date()` yields Invalid Date, so the epoch is
 * pulled out first.
 */
function parseTime(v) {
  const str = s(v);
  if (!str) return null;
  const m = str.match(/\/Date\((-?\d+)/);
  if (m) return new Date(Number(m[1]));
  return str;
}

// ── Row normalizers ─────────────────────────────────────────────────
function toOrder(row) {
  if (!row) return null;
  const qty = n(row.Qty ?? row.Quantity);
  const filled = n(row.TradedQty);
  return normalize.order({
    orderId: row.ExchOrderID || row.BrokerOrderId,
    exchangeOrderId: row.ExchOrderID,
    clientOrderId: row.RemoteOrderID,
    symbol: row.ScripName || row.Symbol,
    exchange: fromVenue(row.Exch, row.ExchType),
    side: fromOrderSide(row.BuySell),
    qty,
    filledQty: filled,
    price: n(row.Rate ?? row.Price),
    triggerPrice: n(row.SLTriggerRate ?? row.StopLossPrice),
    averagePrice: n(row.AveragePrice ?? row.Rate),
    orderType: fromOrderType(row.Rate ?? row.Price, row.SLTriggerRate ?? row.StopLossPrice),
    productType: fromIsIntraday(row.DelvIntra === 'I' ? true : row.DelvIntra === 'D' ? false : row.IsIntraday),
    validity: fromValidity(row.AtMarket ? 0 : row.DisQty),
    status: fromOrderStatus(row.OrderStatus ?? row.Status, { filledQty: filled, qty }),
    statusMessage: s(row.Reason),
    securityId: s(row.ScripCode),
    createdAt: parseTime(row.BrokerOrderTime ?? row.OrderRequesterTime),
    updatedAt: parseTime(row.ExchOrderTime ?? row.BrokerOrderTime),
    raw: row,
  });
}

function toPosition(row) {
  if (!row) return null;
  const net = n(row.NetQty);
  const side = net > 0 ? ORDER_SIDE.BUY : net < 0 ? ORDER_SIDE.SELL : 'FLAT';
  const realized = n(row.BookedPL);
  const unrealized = n(row.MTOM ?? row.MTOMPL);
  return normalize.position({
    symbol: row.ScripName || row.Symbol,
    exchange: fromVenue(row.Exch, row.ExchType),
    side,
    qty: Math.abs(net),
    averagePrice: n(net >= 0 ? row.BuyAvgRate : row.SellAvgRate) || n(row.AvgRate),
    pnl: realized + unrealized,
    product: fromIsIntraday(row.OrderFor === 'I' || row.IsIntraday),
    securityId: s(row.ScripCode),
    lastPrice: n(row.LTP),
    realizedPnl: realized,
    unrealizedPnl: unrealized,
    buyQty: n(row.BuyQty),
    sellQty: n(row.SellQty),
    multiplier: n(row.Multiplier, 1) || 1,
    raw: row,
  });
}

function toHolding(row) {
  if (!row) return null;
  const qty = n(row.Quantity);
  const avg = n(row.AvgRate);
  const ltp = n(row.CurrentPrice ?? row.LTP);
  return normalize.holding({
    symbol: row.Symbol || row.FullName,
    quantity: qty,
    averagePrice: avg,
    currentPrice: ltp,
    pnl: ltp ? (ltp - avg) * qty : 0,
    exchange: fromVenue(row.Exch, row.ExchType) || 'NSE',
    isin: s(row.ISIN),
    securityId: s(row.ScripCode ?? row.NseCode),
    raw: row,
  });
}

function toFunds(data) {
  const rows = (data && (data.EquityMargin || data.body || data)) || {};
  const d = Array.isArray(rows) ? rows[0] || {} : rows;
  const available = n(d.NetAvailableMargin ?? d.AvailableMargin);
  const used = n(d.MarginUtilized ?? d.UtilizedMargin);
  return normalize.funds({
    availableCash: available,
    utilizedMargin: used,
    totalBalance: n(d.TotalMargin) || available + used,
    openingBalance: n(d.FundsPayIn ?? d.Ledgerbalance),
    collateral: n(d.CollateralValueAfterHaircut ?? d.CollateralValue),
    withdrawableBalance: n(d.AvailableMargin ?? available),
    realizedPnl: n(d.BookedPL),
    unrealizedPnl: n(d.MTOM),
    spanMargin: n(d.SpanMargin),
    exposureMargin: n(d.ExposureMargin),
    currency: 'INR',
    raw: d,
  });
}

function toTrade(row) {
  if (!row) return null;
  return normalize.trade({
    tradeId: row.ExchangeTradeID || row.ExchOrderID,
    orderId: row.ExchOrderID,
    exchangeOrderId: row.ExchOrderID,
    clientOrderId: s(row.RemoteOrderID),
    symbol: row.ScripName || row.Symbol,
    exchange: fromVenue(row.Exch, row.ExchType),
    side: fromOrderSide(row.BuySell),
    qty: n(row.Qty ?? row.TradedQty),
    price: n(row.Rate ?? row.Price),
    productType: fromIsIntraday(row.DelvIntra === 'I'),
    securityId: s(row.ScripCode),
    tradedAt: parseTime(row.ExchangeTradeTime ?? row.ExchOrderTime),
    raw: row,
  });
}

// ── Request builders ────────────────────────────────────────────────
function toPlaceOrderBody(req, { clientCode, scripCode }) {
  const venue = toVenue(req.exchange);
  const type = String(req.orderType || '').toUpperCase();
  const needsPrice = type === ORDER_TYPE.LIMIT || type === ORDER_TYPE.SL;
  const needsTrigger = type === ORDER_TYPE.SL || type === ORDER_TYPE.SL_M;

  if (needsPrice && !(n(req.price) > 0)) {
    throw BrokerError.validation(`A ${req.orderType} order needs a limit price.`, { orderType: req.orderType }, BROKER);
  }
  if (needsTrigger && !(n(req.triggerPrice) > 0)) {
    throw BrokerError.validation(`A ${req.orderType} order needs a trigger price.`, { orderType: req.orderType }, BROKER);
  }
  if (![ORDER_TYPE.MARKET, ORDER_TYPE.LIMIT, ORDER_TYPE.SL, ORDER_TYPE.SL_M].includes(type)) {
    throw BrokerError.validation(`5paisa does not support the "${req.orderType}" order type.`, { orderType: req.orderType }, BROKER);
  }

  return {
    ClientCode: clientCode,
    Exchange: venue.exchange,
    ExchangeType: venue.exchangeType,
    ScripCode: Number(scripCode),
    // Price 0 IS the market order signal for 5paisa.
    Price: needsPrice ? n(req.price) : 0,
    StopLossPrice: needsTrigger ? n(req.triggerPrice) : 0,
    OrderType: toOrderSide(req.side),
    Qty: Math.trunc(n(req.qty)),
    DisQty: Math.trunc(n(req.disclosedQty)),
    IsIntraday: toIsIntraday(req.productType),
    IsStopLossOrder: needsTrigger,
    AppSource: cfg.APP_SOURCE,
    RemoteOrderID: req.clientOrderId ? String(req.clientOrderId).slice(0, 20) : '',
    iOrderValidity: toValidity(req.validity),
    AtMarket: !needsPrice,
  };
}

function toModifyOrderBody(req, { clientCode }) {
  return {
    ClientCode: clientCode,
    ExchOrderID: String(req.orderId),
    Price: n(req.price),
    Qty: Math.trunc(n(req.qty)),
    DisQty: Math.trunc(n(req.disclosedQty)),
    StopLossPrice: n(req.triggerPrice),
    AppSource: cfg.APP_SOURCE,
  };
}

module.exports = {
  toVenue, fromVenue,
  toOrderSide, fromOrderSide,
  toIsIntraday, fromIsIntraday,
  fromOrderType,
  toValidity, fromValidity,
  fromOrderStatus, parseTime,
  toOrder, toPosition, toHolding, toFunds, toTrade,
  toPlaceOrderBody, toModifyOrderBody,
};
