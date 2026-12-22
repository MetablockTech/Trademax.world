/**
 * Motilal Oswal ⇄ platform translation.
 *
 * The one genuinely dangerous difference from every other broker in this module
 * is that Motilal sizes orders in LOTS (`quantityinlot`), not shares. Sending a
 * share count there would multiply the order by the lot size — 1 lot of NIFTY
 * is 50 units — so the conversion is explicit and refuses to guess when the lot
 * size is unknown.
 */
const cfg = require('./config');
const normalize = require('../base/normalize');
const { BrokerError } = require('../base/BrokerError');
const { ORDER_SIDE, ORDER_TYPE, PRODUCT_TYPE, VALIDITY, ORDER_STATUS } = require('../constants');

const BROKER = 'MOTILAL_OSWAL';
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
  if (!v) throw BrokerError.validation(`Motilal Oswal does not support the "${ex}" exchange.`, { exchange: ex }, broker);
  return v;
}
const fromExchange = (ex) => EXCHANGE_FROM[String(ex || '').toUpperCase()] || String(ex || '').toUpperCase() || null;

const toTransactionType = (side) =>
  (String(side).toUpperCase() === ORDER_SIDE.SELL ? cfg.TRANSACTION_TYPE.SELL : cfg.TRANSACTION_TYPE.BUY);
const fromTransactionType = (t) => (String(t || '').toUpperCase() === 'SELL' ? ORDER_SIDE.SELL : ORDER_SIDE.BUY);

// ── Product ─────────────────────────────────────────────────────────
const PRODUCT_FROM = {
  DELIVERY: PRODUCT_TYPE.DELIVERY,
  NORMAL: PRODUCT_TYPE.INTRADAY,
  VALUEPLUS: PRODUCT_TYPE.INTRADAY,
  MTF: PRODUCT_TYPE.MTF,
  BO: PRODUCT_TYPE.BO,
};
function toProduct(p, exchange, broker = BROKER) {
  const key = String(p || '').toUpperCase();
  // DELIVERY is a cash-segment product; F&O carry-forward is NORMAL.
  if (isDerivative(exchange) && key === PRODUCT_TYPE.DELIVERY) return cfg.PRODUCT.INTRADAY;
  const v = cfg.PRODUCT[key];
  if (!v) throw BrokerError.validation(`Motilal Oswal does not support the "${p}" product type.`, { product: p }, broker);
  return v;
}
const fromProduct = (p) => PRODUCT_FROM[String(p || '').toUpperCase()] || null;

// ── Order type ──────────────────────────────────────────────────────
/**
 * Motilal has ONE stop-loss order type. A stop-limit carries a price, a
 * stop-market sends price 0 — so the distinction lives in the body, not the
 * type, and the reverse mapping uses the price to tell them apart.
 */
function toOrderType(t, broker = BROKER) {
  const v = cfg.ORDER_TYPE[String(t || '').toUpperCase()];
  if (!v) throw BrokerError.validation(`Motilal Oswal does not support the "${t}" order type.`, { orderType: t }, broker);
  return v;
}
function fromOrderType(t, price) {
  const key = String(t || '').toUpperCase();
  if (key === 'MARKET') return ORDER_TYPE.MARKET;
  if (key === 'LIMIT') return ORDER_TYPE.LIMIT;
  if (key === 'STOPLOSS') return n(price) > 0 ? ORDER_TYPE.SL : ORDER_TYPE.SL_M;
  return null;
}

const toValidity = (v) => (String(v || '').toUpperCase() === VALIDITY.IOC ? cfg.VALIDITY.IOC : cfg.VALIDITY.DAY);
const fromValidity = (v) => (String(v || '').toUpperCase() === 'IOC' ? VALIDITY.IOC : VALIDITY.DAY);

// ── Status ──────────────────────────────────────────────────────────
function fromOrderStatus(status, { filledQty = 0, qty = 0 } = {}) {
  const st = String(status || '').toLowerCase().trim();
  if (st.includes('traded') || st.includes('executed') || st === 'complete') return ORDER_STATUS.FILLED;
  if (st.includes('reject')) return ORDER_STATUS.REJECTED;
  if (st.includes('cancel')) return ORDER_STATUS.CANCELLED;
  if (st.includes('expire')) return ORDER_STATUS.EXPIRED;
  if (st.includes('confirm') || st.includes('open') || st.includes('pending')) {
    return filledQty > 0 && filledQty < qty ? ORDER_STATUS.PARTIALLY_FILLED : ORDER_STATUS.EXCHANGE_ACCEPTED;
  }
  return ORDER_STATUS.BROKER_ACCEPTED;
}

// ── Row normalizers ─────────────────────────────────────────────────
/**
 * Motilal reports order quantities in SHARES on the read side (`orderqty`)
 * even though it accepts lots on the write side.
 */
function toOrder(row) {
  if (!row) return null;
  const qty = n(row.orderqty ?? row.totalqtyremaining);
  const filled = n(row.tradedqty);
  return normalize.order({
    orderId: row.uniqueorderid || row.orderid,
    exchangeOrderId: row.exchangeorderid,
    clientOrderId: row.tag,
    symbol: row.symbol || row.tradingsymbol,
    exchange: fromExchange(row.exchange),
    side: fromTransactionType(row.buyorsell),
    qty,
    filledQty: filled,
    price: n(row.price),
    triggerPrice: n(row.triggerprice),
    averagePrice: n(row.averageprice ?? row.tradedprice),
    orderType: fromOrderType(row.ordertype, row.price),
    productType: fromProduct(row.producttype),
    validity: fromValidity(row.orderduration),
    status: fromOrderStatus(row.orderstatus, { filledQty: filled, qty }),
    statusMessage: s(row.error || row.rejectionreason),
    securityId: s(row.symboltoken),
    createdAt: row.ordergenerationtype ? row.orderentrytime : row.orderentrytime,
    updatedAt: row.lastmodifiedtime || row.orderentrytime,
    raw: row,
  });
}

function toPosition(row) {
  if (!row) return null;
  const buy = n(row.buyquantity);
  const sell = n(row.sellquantity);
  const net = row.netquantity != null ? n(row.netquantity) : buy - sell;
  const side = net > 0 ? ORDER_SIDE.BUY : net < 0 ? ORDER_SIDE.SELL : 'FLAT';
  return normalize.position({
    symbol: row.symbol || row.tradingsymbol,
    exchange: fromExchange(row.exchange),
    side,
    qty: Math.abs(net),
    averagePrice: n(net >= 0 ? row.buyamount / (buy || 1) : row.sellamount / (sell || 1)) || n(row.avgprice),
    pnl: n(row.mtm) + n(row.bookedprofitloss),
    product: fromProduct(row.productname || row.producttype),
    securityId: s(row.symboltoken),
    lastPrice: n(row.LTP ?? row.ltp),
    realizedPnl: n(row.bookedprofitloss),
    unrealizedPnl: n(row.mtm),
    buyQty: buy,
    sellQty: sell,
    multiplier: n(row.marketlot, 1) || 1,
    raw: row,
  });
}

function toHolding(row) {
  if (!row) return null;
  const qty = n(row.dpquantity ?? row.quantity);
  const avg = n(row.buyavgprice ?? row.averageprice);
  const ltp = n(row.LTP ?? row.ltp);
  return normalize.holding({
    symbol: row.scripname || row.symbol,
    quantity: qty,
    averagePrice: avg,
    currentPrice: ltp,
    pnl: ltp ? (ltp - avg) * qty : 0,
    exchange: fromExchange(row.exchange || 'NSE'),
    isin: s(row.isin),
    securityId: s(row.nseSymbolToken || row.symboltoken),
    collateralQty: n(row.collateralquantity),
    raw: row,
  });
}

function toFunds(data) {
  const d = (data && (data.data || data)) || {};
  const row = Array.isArray(d) ? d[0] || {} : d;
  const available = n(row.marginavailable ?? row.availablemargin);
  const used = n(row.marginutilized ?? row.marginused);
  return normalize.funds({
    availableCash: available,
    utilizedMargin: used,
    totalBalance: n(row.totaldeposit) || available + used,
    openingBalance: n(row.deposit ?? row.openingbalance),
    collateral: n(row.collateralvalue),
    withdrawableBalance: n(row.withdrawablebalance ?? available),
    realizedPnl: n(row.bookedprofitloss),
    unrealizedPnl: n(row.mtm),
    spanMargin: n(row.spanmargin),
    exposureMargin: n(row.exposuremargin),
    currency: 'INR',
    raw: row,
  });
}

function toTrade(row) {
  if (!row) return null;
  return normalize.trade({
    tradeId: row.tradeid || row.uniqueorderid,
    orderId: row.uniqueorderid || row.orderid,
    exchangeOrderId: row.exchangeorderid,
    clientOrderId: s(row.tag),
    symbol: row.symbol || row.tradingsymbol,
    exchange: fromExchange(row.exchange),
    side: fromTransactionType(row.buyorsell),
    qty: n(row.tradeqty ?? row.tradedqty),
    price: n(row.tradeprice ?? row.tradedprice),
    productType: fromProduct(row.producttype),
    securityId: s(row.symboltoken),
    tradedAt: row.tradetime || row.orderentrytime,
    raw: row,
  });
}

function toQuote(row) {
  if (!row) return null;
  return normalize.quote({
    symbol: row.symbol || row.tradingsymbol,
    exchange: fromExchange(row.exchange),
    lastPrice: n(row.ltp),
    open: n(row.open),
    high: n(row.high),
    low: n(row.low),
    close: n(row.close ?? row.prevclose),
    volume: n(row.volume),
    securityId: s(row.symboltoken),
    raw: row,
  });
}

// ── Request builders ────────────────────────────────────────────────
/**
 * Motilal sizes orders in LOTS. `lotSize` comes from the instrument catalogue
 * via SymbolResolver; if the platform does not know it, the order is refused
 * rather than sent with a guess — silently submitting a share count as a lot
 * count would inflate the order by the whole lot size.
 */
function toQuantityInLot(qty, lotSize, symbol, broker = BROKER) {
  const shares = Math.trunc(n(qty));
  const lot = Math.trunc(n(lotSize));
  if (!lot || lot < 1) {
    throw BrokerError.validation(
      `Motilal Oswal sizes orders in lots and the lot size for "${symbol}" is unknown. Import instruments for this exchange first.`,
      { symbol },
      broker
    );
  }
  if (shares % lot !== 0) {
    throw BrokerError.validation(
      `Quantity ${shares} is not a multiple of the lot size (${lot}) for "${symbol}".`,
      { symbol, qty: shares, lotSize: lot },
      broker
    );
  }
  return shares / lot;
}

function toPlaceOrderBody(req, { clientCode, symbolToken, lotSize }) {
  const exchange = toExchange(req.exchange);
  const ordertype = toOrderType(req.orderType);
  const isStop = ordertype === cfg.ORDER_TYPE.SL;
  const needsPrice = String(req.orderType).toUpperCase() === ORDER_TYPE.LIMIT || String(req.orderType).toUpperCase() === ORDER_TYPE.SL;

  if (needsPrice && !(n(req.price) > 0)) {
    throw BrokerError.validation(`A ${req.orderType} order needs a limit price.`, { orderType: req.orderType }, BROKER);
  }
  if (isStop && !(n(req.triggerPrice) > 0)) {
    throw BrokerError.validation(`A ${req.orderType} order needs a trigger price.`, { orderType: req.orderType }, BROKER);
  }

  return {
    clientcode: clientCode,
    exchange,
    symboltoken: Number(symbolToken),
    buyorsell: toTransactionType(req.side),
    ordertype,
    producttype: toProduct(req.productType, req.exchange),
    orderduration: toValidity(req.validity),
    price: needsPrice ? n(req.price) : 0,
    triggerprice: n(req.triggerPrice),
    quantityinlot: toQuantityInLot(req.qty, lotSize, req.symbol),
    disclosedquantity: Math.trunc(n(req.disclosedQty)),
    amoorder: req.amo ? 'Y' : 'N',
    algoid: '',
    goodtilldate: '',
    tag: req.clientOrderId ? String(req.clientOrderId).slice(0, 20) : '',
  };
}

function toModifyOrderBody(req, { lotSize, symbol }) {
  const body = { uniqueorderid: String(req.orderId) };
  if (req.qty != null) body.quantityinlot = toQuantityInLot(req.qty, lotSize, symbol);
  if (req.price != null) body.price = n(req.price);
  if (req.triggerPrice != null) body.triggerprice = n(req.triggerPrice);
  if (req.orderType) body.ordertype = toOrderType(req.orderType);
  if (req.validity) body.orderduration = toValidity(req.validity);
  if (req.disclosedQty != null) body.disclosedquantity = Math.trunc(n(req.disclosedQty));
  return body;
}

module.exports = {
  toExchange, fromExchange,
  toTransactionType, fromTransactionType,
  toProduct, fromProduct,
  toOrderType, fromOrderType,
  toValidity, fromValidity,
  fromOrderStatus,
  toOrder, toPosition, toHolding, toFunds, toTrade, toQuote,
  toPlaceOrderBody, toModifyOrderBody, toQuantityInLot,
  isDerivative,
};
