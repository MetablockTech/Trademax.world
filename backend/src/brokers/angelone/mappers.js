/**
 * Angel One ⇄ platform translation. Enums + row normalizers.
 */
const cfg = require('./config');
const normalize = require('../base/normalize');
const { BrokerError } = require('../base/BrokerError');
const { ORDER_SIDE, ORDER_TYPE, PRODUCT_TYPE, VALIDITY, EXCHANGE, ORDER_STATUS } = require('../constants');

const BROKER = 'ANGEL_ONE';
const n = normalize.coerce.num;
const s = normalize.coerce.str;

// Exchange — Angel uses the same codes as us (NSE/BSE/NFO/BFO/MCX/CDS).
const toExchange = (ex) => {
  const e = String(ex || '').toUpperCase();
  if (cfg.EXCHANGE[e]) return e;
  throw BrokerError.validation(`Angel One does not support the "${ex}" exchange.`, { exchange: ex }, BROKER);
};
const fromExchange = (ex) => String(ex || '').toUpperCase() || null;

const toTransactionType = (side) => (String(side).toUpperCase() === ORDER_SIDE.SELL ? 'SELL' : 'BUY');
const fromTransactionType = (t) => (String(t || '').toUpperCase() === 'SELL' ? ORDER_SIDE.SELL : ORDER_SIDE.BUY);

// Product type
const PRODUCT_TO = {
  [PRODUCT_TYPE.DELIVERY]: cfg.PRODUCT_TYPE.DELIVERY,
  [PRODUCT_TYPE.INTRADAY]: cfg.PRODUCT_TYPE.INTRADAY,
  [PRODUCT_TYPE.MARGIN]: cfg.PRODUCT_TYPE.MARGIN,
  [PRODUCT_TYPE.MTF]: cfg.PRODUCT_TYPE.DELIVERY,
  [PRODUCT_TYPE.CO]: cfg.PRODUCT_TYPE.CO,
  [PRODUCT_TYPE.BO]: cfg.PRODUCT_TYPE.BO,
};
const PRODUCT_FROM = { DELIVERY: PRODUCT_TYPE.DELIVERY, INTRADAY: PRODUCT_TYPE.INTRADAY, MARGIN: PRODUCT_TYPE.MARGIN, CARRYFORWARD: PRODUCT_TYPE.MARGIN, BO: PRODUCT_TYPE.BO, CO: PRODUCT_TYPE.CO };
function toProductType(p, exchange) {
  // F&O carry positions use CARRYFORWARD on Angel; DELIVERY only applies to cash.
  const isFO = ['NFO', 'BFO', 'MCX', 'CDS', 'NCDEX'].includes(String(exchange).toUpperCase());
  if (isFO && (p === PRODUCT_TYPE.DELIVERY || p === PRODUCT_TYPE.MARGIN)) return cfg.PRODUCT_TYPE.CARRYFORWARD;
  const v = PRODUCT_TO[String(p || '').toUpperCase()];
  if (!v) throw BrokerError.validation(`Angel One does not support the "${p}" product type.`, { product: p }, BROKER);
  return v;
}
const fromProductType = (p) => PRODUCT_FROM[String(p || '').toUpperCase()] || null;

// Order type
const ORDER_TYPE_TO = {
  [ORDER_TYPE.MARKET]: cfg.ORDER_TYPE.MARKET,
  [ORDER_TYPE.LIMIT]: cfg.ORDER_TYPE.LIMIT,
  [ORDER_TYPE.SL]: cfg.ORDER_TYPE.STOPLOSS_LIMIT,
  [ORDER_TYPE.SL_M]: cfg.ORDER_TYPE.STOPLOSS_MARKET,
};
const ORDER_TYPE_FROM = { MARKET: ORDER_TYPE.MARKET, LIMIT: ORDER_TYPE.LIMIT, STOPLOSS_LIMIT: ORDER_TYPE.SL, STOPLOSS_MARKET: ORDER_TYPE.SL_M };
function toOrderType(t) {
  const v = ORDER_TYPE_TO[String(t || '').toUpperCase()];
  if (!v) throw BrokerError.validation(`Angel One does not support the "${t}" order type.`, { orderType: t }, BROKER);
  return v;
}
const fromOrderType = (t) => ORDER_TYPE_FROM[String(t || '').toUpperCase()] || null;

const toValidity = (v) => (String(v || '').toUpperCase() === VALIDITY.IOC ? cfg.DURATION.IOC : cfg.DURATION.DAY);
const fromValidity = (v) => (String(v || '').toUpperCase() === 'IOC' ? VALIDITY.IOC : VALIDITY.DAY);

// Status — Angel returns human-ish strings ("complete", "rejected", "open", …).
function fromOrderStatus(status) {
  const st = String(status || '').toLowerCase();
  if (st.includes('complete') || st === 'traded' || st === 'filled') return ORDER_STATUS.FILLED;
  if (st.includes('partial')) return ORDER_STATUS.PARTIALLY_FILLED;
  if (st.includes('reject')) return ORDER_STATUS.REJECTED;
  if (st.includes('cancel')) return ORDER_STATUS.CANCELLED;
  if (st.includes('trigger pending') || st.includes('open pending') || st.includes('modified') || st === 'open' || st === 'validation pending' || st === 'put order req received' || st === 'after market order req received') return ORDER_STATUS.EXCHANGE_ACCEPTED;
  return ORDER_STATUS.BROKER_ACCEPTED;
}

// ── Row normalizers ──
function toOrder(row) {
  if (!row) return null;
  return normalize.order({
    orderId: row.orderid, exchangeOrderId: row.exchorderid, clientOrderId: row.ordertag,
    symbol: (row.tradingsymbol || '').replace(/-EQ$/i, ''), exchange: fromExchange(row.exchange),
    side: fromTransactionType(row.transactiontype),
    qty: n(row.quantity), filledQty: n(row.filledshares), pendingQty: n(row.unfilledshares),
    price: n(row.price), triggerPrice: n(row.triggerprice), averagePrice: n(row.averageprice),
    orderType: fromOrderType(row.ordertype), productType: fromProductType(row.producttype), validity: fromValidity(row.duration),
    status: fromOrderStatus(row.orderstatus || row.status), statusMessage: s(row.text),
    securityId: s(row.symboltoken), createdAt: row.updatetime || row.exchtime, updatedAt: row.updatetime,
    raw: row,
  });
}

function toPosition(row) {
  if (!row) return null;
  const net = n(row.netqty);
  const side = net > 0 ? ORDER_SIDE.BUY : net < 0 ? ORDER_SIDE.SELL : 'FLAT';
  return normalize.position({
    symbol: (row.tradingsymbol || row.symbolname || '').replace(/-EQ$/i, ''), exchange: fromExchange(row.exchange),
    side, qty: Math.abs(net), averagePrice: n(row.netprice || row.avgnetprice || row.buyavgprice),
    pnl: n(row.pnl || row.realised) + n(row.unrealised), product: fromProductType(row.producttype),
    securityId: s(row.symboltoken), lastPrice: n(row.ltp), realizedPnl: n(row.realised), unrealizedPnl: n(row.unrealised),
    buyQty: n(row.buyqty), sellQty: n(row.sellqty), raw: row,
  });
}

function toHolding(row) {
  if (!row) return null;
  const qty = n(row.quantity);
  const avg = n(row.averageprice);
  const ltp = n(row.ltp);
  return normalize.holding({
    symbol: (row.tradingsymbol || '').replace(/-EQ$/i, ''), quantity: qty, averagePrice: avg, currentPrice: ltp,
    pnl: n(row.profitandloss) || (ltp ? (ltp - avg) * qty : 0), exchange: fromExchange(row.exchange), isin: s(row.isin),
    securityId: s(row.symboltoken), pnlPercent: n(row.pnlpercentage), raw: row,
  });
}

function toFunds(row) {
  if (!row) return normalize.funds({});
  return normalize.funds({
    availableCash: n(row.availablecash), utilizedMargin: n(row.utiliseddebits || row.utilisedpayout),
    totalBalance: n(row.net), collateral: n(row.collateral), realizedPnl: n(row.realisedm2m || row.m2mrealized),
    unrealizedPnl: n(row.unrealisedm2m || row.m2munrealized), currency: 'INR', raw: row,
  });
}

function toTrade(row) {
  if (!row) return null;
  return normalize.trade({
    tradeId: row.fillid || row.tradeid, orderId: row.orderid, exchangeOrderId: row.exchorderid,
    symbol: (row.tradingsymbol || '').replace(/-EQ$/i, ''), exchange: fromExchange(row.exchange),
    side: fromTransactionType(row.transactiontype), qty: n(row.fillsize || row.tradeqty), price: n(row.fillprice || row.tradeprice),
    productType: fromProductType(row.producttype), securityId: s(row.symboltoken), tradedAt: row.filltime || row.exchtime, raw: row,
  });
}

/** Angel needs the tradingsymbol WITH its segment suffix (e.g. SBIN-EQ). */
function angelTradingSymbol(symbol, exchange) {
  const sym = String(symbol || '').toUpperCase();
  if (sym.includes('-')) return sym; // already suffixed
  if ((exchange === 'NSE' || exchange === 'BSE')) return `${sym}-EQ`;
  return sym; // F&O symbols are already full contract names in the catalogue
}

function toPlaceOrderBody(req) {
  if (!req.securityId) {
    throw new BrokerError('SYMBOL_NOT_FOUND', `Could not resolve "${req.symbol}" to an Angel One symbol token.`, {
      broker: BROKER, details: { symbol: req.symbol, exchange: req.exchange },
    });
  }
  const exchange = toExchange(req.exchange);
  const isSL = req.orderType === ORDER_TYPE.SL || req.orderType === ORDER_TYPE.SL_M;
  return {
    variety: isSL ? cfg.VARIETY.STOPLOSS : (req.amo ? cfg.VARIETY.AMO : cfg.VARIETY.NORMAL),
    tradingsymbol: angelTradingSymbol(req.symbol, exchange),
    symboltoken: String(req.securityId),
    transactiontype: toTransactionType(req.side),
    exchange,
    ordertype: toOrderType(req.orderType),
    producttype: toProductType(req.productType, exchange),
    duration: toValidity(req.validity),
    price: String(n(req.price)),
    triggerprice: String(n(req.triggerPrice)),
    squareoff: '0',
    stoploss: '0',
    quantity: String(Math.trunc(n(req.qty))),
    ...(req.clientOrderId ? { ordertag: String(req.clientOrderId).slice(0, 20) } : {}),
  };
}

function toModifyOrderBody(req) {
  const body = { variety: cfg.VARIETY.NORMAL, orderid: String(req.orderId) };
  if (req.qty != null) body.quantity = String(Math.trunc(n(req.qty)));
  if (req.price != null) body.price = String(n(req.price));
  if (req.triggerPrice != null) body.triggerprice = String(n(req.triggerPrice));
  if (req.orderType) body.ordertype = toOrderType(req.orderType);
  if (req.validity) body.duration = toValidity(req.validity);
  if (req.exchange) body.exchange = toExchange(req.exchange);
  if (req.symbol) body.tradingsymbol = angelTradingSymbol(req.symbol, req.exchange);
  if (req.securityId) body.symboltoken = String(req.securityId);
  return body;
}

module.exports = {
  toExchange, fromExchange, toTransactionType, fromTransactionType, toProductType, fromProductType,
  toOrderType, fromOrderType, toValidity, fromValidity, fromOrderStatus,
  toOrder, toPosition, toHolding, toFunds, toTrade, toPlaceOrderBody, toModifyOrderBody, angelTradingSymbol,
};
