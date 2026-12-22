/**
 * Alice Blue (ANT API v2) ⇄ platform translation.
 *
 * Alice Blue names its order fields in an abbreviated style (`pCode`, `prctyp`,
 * `transtype`, `trigprice`) and identifies the instrument by a numeric
 * `symbol_id` on the chosen exchange. All of that stops here.
 */
const cfg = require('./config');
const normalize = require('../base/normalize');
const { BrokerError } = require('../base/BrokerError');
const { ORDER_SIDE, ORDER_TYPE, PRODUCT_TYPE, VALIDITY, ORDER_STATUS } = require('../constants');

const BROKER = 'ALICE_BLUE';
const n = normalize.coerce.num;
const s = normalize.coerce.str;

const DERIVATIVE_EXCHANGES = ['NFO', 'BFO', 'MCX', 'CDS', 'BCD'];
const isDerivative = (ex) => DERIVATIVE_EXCHANGES.includes(String(ex || '').toUpperCase());

function toExchange(ex, broker = BROKER) {
  const e = String(ex || '').toUpperCase();
  if (cfg.EXCHANGE[e]) return e;
  throw BrokerError.validation(`Alice Blue does not support the "${ex}" exchange.`, { exchange: ex }, broker);
}
const fromExchange = (ex) => String(ex || '').toUpperCase() || null;

const toTransactionType = (side) =>
  (String(side).toUpperCase() === ORDER_SIDE.SELL ? cfg.TRANSACTION_TYPE.SELL : cfg.TRANSACTION_TYPE.BUY);
const fromTransactionType = (t) => (String(t || '').toUpperCase() === 'SELL' ? ORDER_SIDE.SELL : ORDER_SIDE.BUY);

// ── Product ─────────────────────────────────────────────────────────
const PRODUCT_TO = {
  [PRODUCT_TYPE.DELIVERY]: cfg.PRODUCT.CNC,
  [PRODUCT_TYPE.INTRADAY]: cfg.PRODUCT.MIS,
  [PRODUCT_TYPE.MARGIN]: cfg.PRODUCT.NRML,
  [PRODUCT_TYPE.MTF]: cfg.PRODUCT.MTF,
  [PRODUCT_TYPE.CO]: cfg.PRODUCT.CO,
  [PRODUCT_TYPE.BO]: cfg.PRODUCT.BO,
};
const PRODUCT_FROM = {
  CNC: PRODUCT_TYPE.DELIVERY,
  MIS: PRODUCT_TYPE.INTRADAY,
  NRML: PRODUCT_TYPE.MARGIN,
  MTF: PRODUCT_TYPE.MTF,
  CO: PRODUCT_TYPE.CO,
  BO: PRODUCT_TYPE.BO,
};
function toProduct(p, exchange, broker = BROKER) {
  const key = String(p || '').toUpperCase();
  // CNC is cash-only; F&O carry-forward is NRML.
  if (isDerivative(exchange) && key === PRODUCT_TYPE.DELIVERY) return cfg.PRODUCT.NRML;
  const v = PRODUCT_TO[key];
  if (!v) throw BrokerError.validation(`Alice Blue does not support the "${p}" product type.`, { product: p }, broker);
  return v;
}
const fromProduct = (p) => PRODUCT_FROM[String(p || '').toUpperCase()] || null;

// ── Order type ──────────────────────────────────────────────────────
const ORDER_TYPE_TO = {
  [ORDER_TYPE.MARKET]: cfg.ORDER_TYPE.MARKET,
  [ORDER_TYPE.LIMIT]: cfg.ORDER_TYPE.LIMIT,
  [ORDER_TYPE.SL]: cfg.ORDER_TYPE.SL,
  [ORDER_TYPE.SL_M]: cfg.ORDER_TYPE.SL_M,
};
const ORDER_TYPE_FROM = { MKT: ORDER_TYPE.MARKET, L: ORDER_TYPE.LIMIT, SL: ORDER_TYPE.SL, 'SL-M': ORDER_TYPE.SL_M };
function toOrderType(t, broker = BROKER) {
  const v = ORDER_TYPE_TO[String(t || '').toUpperCase()];
  if (!v) throw BrokerError.validation(`Alice Blue does not support the "${t}" order type.`, { orderType: t }, broker);
  return v;
}
const fromOrderType = (t) => ORDER_TYPE_FROM[String(t || '').toUpperCase()] || null;

const toValidity = (v) => (String(v || '').toUpperCase() === VALIDITY.IOC ? cfg.VALIDITY.IOC : cfg.VALIDITY.DAY);
const fromValidity = (v) => (String(v || '').toUpperCase() === 'IOC' ? VALIDITY.IOC : VALIDITY.DAY);

// ── Status ──────────────────────────────────────────────────────────
/** Alice Blue reports a partial fill as `open` with filledQty climbing. */
function fromOrderStatus(status, { filledQty = 0, qty = 0 } = {}) {
  const st = String(status || '').toLowerCase().trim();
  if (st === 'complete' || st === 'completed') return ORDER_STATUS.FILLED;
  if (st === 'rejected') return ORDER_STATUS.REJECTED;
  if (st === 'cancelled' || st === 'canceled') return ORDER_STATUS.CANCELLED;
  if (st === 'open' || st === 'trigger pending' || st === 'trigger_pending' || st === 'modified') {
    return filledQty > 0 && filledQty < qty ? ORDER_STATUS.PARTIALLY_FILLED : ORDER_STATUS.EXCHANGE_ACCEPTED;
  }
  if (st === 'pending' || st === 'put order req received' || st === 'after market order req received') {
    return ORDER_STATUS.BROKER_ACCEPTED;
  }
  return ORDER_STATUS.BROKER_ACCEPTED;
}

// ── Row normalizers ─────────────────────────────────────────────────
function toOrder(row) {
  if (!row) return null;
  const qty = n(row.Qty ?? row.quantity);
  const filled = n(row.Fillshares ?? row.filledShares);
  return normalize.order({
    orderId: row.Nstordno || row.nestOrderNumber,
    exchangeOrderId: row.ExchOrdID || row.exchangeOrderId,
    clientOrderId: row.remarks || row.orderTag,
    symbol: row.Trsym || row.tradingSymbol || row.Sym,
    exchange: fromExchange(row.Exchange || row.exchange),
    side: fromTransactionType(row.Trantype || row.transactionType),
    qty,
    filledQty: filled,
    price: n(row.Prc ?? row.price),
    triggerPrice: n(row.Trgprc ?? row.triggerPrice),
    averagePrice: n(row.Avgprc ?? row.averagePrice),
    orderType: fromOrderType(row.Prctype || row.orderType),
    productType: fromProduct(row.Pcode || row.productCode),
    validity: fromValidity(row.Validity || row.duration),
    status: fromOrderStatus(row.Status || row.orderStatus, { filledQty: filled, qty }),
    statusMessage: s(row.RejReason || row.rejectionReason),
    securityId: s(row.token || row.symbolId),
    createdAt: row.OrderedTime || row.orderTime,
    updatedAt: row.ExchConfrmtime || row.OrderedTime,
    raw: row,
  });
}

function toPosition(row) {
  if (!row) return null;
  const net = n(row.Netqty ?? row.netQuantity);
  const side = net > 0 ? ORDER_SIDE.BUY : net < 0 ? ORDER_SIDE.SELL : 'FLAT';
  const realized = n(row.realisedprofitloss ?? row.realisedPnl);
  const unrealized = n(row.unrealisedprofitloss ?? row.unrealisedPnl);
  return normalize.position({
    symbol: row.Tsym || row.tradingSymbol,
    exchange: fromExchange(row.Exchange || row.exchange),
    side,
    qty: Math.abs(net),
    averagePrice: n(row.NetBuyavgprc ?? row.averagePrice ?? row.Netavgprc),
    pnl: realized + unrealized,
    product: fromProduct(row.Pcode || row.productCode),
    securityId: s(row.Token || row.token),
    lastPrice: n(row.LTP ?? row.ltp),
    realizedPnl: realized,
    unrealizedPnl: unrealized,
    buyQty: n(row.Bqty ?? row.buyQty),
    sellQty: n(row.Sqty ?? row.sellQty),
    multiplier: n(row.Multiplier, 1) || 1,
    raw: row,
  });
}

function toHolding(row) {
  if (!row) return null;
  // Holdings nest the listing under `Nsetsym`/`Bsetsym` style fields; the
  // ANT payload exposes them via a `SriptName`/`Token` pair per exchange.
  const qty = n(row.Holdqty ?? row.holdingQuantity ?? row.Btstqty) + n(row.NonPoaHoldQty);
  const avg = n(row.Price ?? row.averagePrice);
  const ltp = n(row.LTP ?? row.ltp);
  return normalize.holding({
    symbol: row.Tsym || row.tradingSymbol || row.SriptName,
    quantity: qty,
    averagePrice: avg,
    currentPrice: ltp,
    pnl: ltp ? (ltp - avg) * qty : 0,
    exchange: fromExchange(row.ExchSeg || row.exchange || 'NSE'),
    isin: s(row.isin),
    securityId: s(row.Token || row.token),
    collateralQty: n(row.CollateralQty),
    t1Qty: n(row.Btstqty),
    raw: row,
  });
}

/** `/limits/getRmsLimits` → an array whose first row is the equity segment. */
function toFunds(data) {
  const d = (Array.isArray(data) ? data[0] : data) || {};
  const available = n(d.net ?? d.cashmarginavailable);
  const used = n(d.marginused ?? d.MarginUsed);
  return normalize.funds({
    availableCash: available,
    utilizedMargin: used,
    totalBalance: available + used,
    openingBalance: n(d.cashmarginavailable ?? d.openingBalance),
    collateral: n(d.collateralvalue ?? d.collateral),
    withdrawableBalance: n(d.withdrawal ?? available),
    realizedPnl: n(d.realizedMTM ?? d.realisedMTM),
    unrealizedPnl: n(d.unrealizedMTM ?? d.unrealisedMTM),
    spanMargin: n(d.spanmargin),
    exposureMargin: n(d.exposuremargin),
    currency: 'INR',
    raw: d,
  });
}

function toTrade(row) {
  if (!row) return null;
  return normalize.trade({
    tradeId: row.Filledqty ? row.FillId || row.Nstordno : row.Nstordno,
    orderId: row.Nstordno || row.nestOrderNumber,
    exchangeOrderId: row.ExchOrdID,
    clientOrderId: s(row.remarks),
    symbol: row.Tsym || row.tradingSymbol,
    exchange: fromExchange(row.Exchange || row.exchange),
    side: fromTransactionType(row.Trantype || row.transactionType),
    qty: n(row.Filledqty ?? row.filledQuantity),
    price: n(row.Avgprc ?? row.tradePrice ?? row.Prc),
    productType: fromProduct(row.Pcode || row.productCode),
    securityId: s(row.token),
    tradedAt: row.ExchConfrmtime || row.OrderedTime,
    raw: row,
  });
}

function toQuote(row) {
  if (!row) return null;
  return normalize.quote({
    symbol: row.TSymbol || row.tradingSymbol,
    exchange: fromExchange(row.Exchange || row.exch),
    lastPrice: n(row.LTP ?? row.Ltp),
    open: n(row.Open),
    high: n(row.High),
    low: n(row.Low),
    close: n(row.PrvClose ?? row.Close),
    bid: n(row.BRate ?? row.bestBidPrice),
    ask: n(row.SRate ?? row.bestAskPrice),
    volume: n(row.TradeVolume ?? row.volume),
    oi: n(row.OpenInterest),
    securityId: s(row.token),
    raw: row,
  });
}

// ── Request builders ────────────────────────────────────────────────
/**
 * `/placeOrder/executePlaceOrder` takes an ARRAY of orders (Alice Blue supports
 * basket placement); a single order is a one-element array. `symbolId` is the
 * numeric exchange token from SymbolResolver.
 */
function toPlaceOrderBody(req, { symbolId, tradingSymbol }) {
  const exch = toExchange(req.exchange);
  const prctyp = toOrderType(req.orderType);
  const needsPrice = prctyp === cfg.ORDER_TYPE.LIMIT || prctyp === cfg.ORDER_TYPE.SL;
  const needsTrigger = prctyp === cfg.ORDER_TYPE.SL || prctyp === cfg.ORDER_TYPE.SL_M;

  if (needsPrice && !(n(req.price) > 0)) {
    throw BrokerError.validation(`A ${req.orderType} order needs a limit price.`, { orderType: req.orderType }, BROKER);
  }
  if (needsTrigger && !(n(req.triggerPrice) > 0)) {
    throw BrokerError.validation(`A ${req.orderType} order needs a trigger price.`, { orderType: req.orderType }, BROKER);
  }

  return [{
    complexty: req.amo ? cfg.COMPLEXITY.AMO : cfg.COMPLEXITY.REGULAR,
    discqty: String(Math.trunc(n(req.disclosedQty))),
    exch,
    pCode: toProduct(req.productType, exch),
    prctyp,
    price: String(needsPrice ? n(req.price) : 0),
    qty: String(Math.trunc(n(req.qty))),
    ret: toValidity(req.validity),
    symbol_id: String(symbolId),
    trading_symbol: tradingSymbol,
    transtype: toTransactionType(req.side),
    trigprice: String(needsTrigger ? n(req.triggerPrice) : 0),
    // Echoed back on the order book so a retry can be reconciled.
    orderTag: req.clientOrderId ? String(req.clientOrderId).slice(0, 20) : undefined,
  }];
}

/**
 * `/placeOrder/modifyOrder` — Alice Blue replaces the order outright, so it
 * wants the FULL target state (quantity, price, type, product), not a delta.
 * The caller supplies the existing order's values for anything unchanged.
 */
function toModifyOrderBody(req, { symbolId, tradingSymbol, exchange, productType }) {
  const exch = toExchange(exchange);
  return {
    nestOrderNumber: String(req.orderId),
    exch,
    filledQuantity: Math.trunc(n(req.filledQty)),
    qty: String(Math.trunc(n(req.qty))),
    price: String(n(req.price)),
    trigPrice: String(n(req.triggerPrice)),
    prctyp: toOrderType(req.orderType || ORDER_TYPE.LIMIT),
    pCode: toProduct(productType || PRODUCT_TYPE.INTRADAY, exch),
    ret: toValidity(req.validity),
    trading_symbol: tradingSymbol,
    symbol_id: String(symbolId),
  };
}

module.exports = {
  toExchange, fromExchange,
  toTransactionType, fromTransactionType,
  toProduct, fromProduct,
  toOrderType, fromOrderType,
  toValidity, fromValidity,
  fromOrderStatus,
  toOrder, toPosition, toHolding, toFunds, toTrade, toQuote,
  toPlaceOrderBody, toModifyOrderBody,
  isDerivative,
};
