/**
 * Kotak Neo ⇄ platform translation.
 *
 * Neo abbreviates everything to two-letter keys on the write side (`ts`, `tt`,
 * `pc`, `pr`, `pt`, `qt`, `rt`, `tp`) and slightly longer ones on the read side
 * (`trdSym`, `trnsTp`, `prcTp`). It also addresses a venue as a lower-case
 * "exchange_segment" pair (`nse_cm`, `nse_fo`).
 */
const cfg = require('./config');
const normalize = require('../base/normalize');
const { BrokerError } = require('../base/BrokerError');
const { ORDER_SIDE, ORDER_TYPE, PRODUCT_TYPE, VALIDITY, ORDER_STATUS } = require('../constants');

const BROKER = 'KOTAK';
const n = normalize.coerce.num;
const s = normalize.coerce.str;

const DERIVATIVE_EXCHANGES = ['NFO', 'BFO', 'MCX', 'CDS', 'BCD'];
const isDerivative = (ex) => DERIVATIVE_EXCHANGES.includes(String(ex || '').toUpperCase());

const SEGMENT_FROM = Object.entries(cfg.EXCHANGE_SEGMENT).reduce((acc, [ours, theirs]) => {
  acc[theirs] = ours;
  return acc;
}, {});

function toSegment(ex, broker = BROKER) {
  const e = String(ex || '').toUpperCase();
  const v = cfg.EXCHANGE_SEGMENT[e];
  if (!v) throw BrokerError.validation(`Kotak Neo does not support the "${ex}" exchange.`, { exchange: ex }, broker);
  return v;
}
const fromSegment = (seg) => SEGMENT_FROM[String(seg || '').toLowerCase()] || String(seg || '').toUpperCase() || null;

const toTransactionType = (side) =>
  (String(side).toUpperCase() === ORDER_SIDE.SELL ? cfg.TRANSACTION_TYPE.SELL : cfg.TRANSACTION_TYPE.BUY);
const fromTransactionType = (t) => (String(t || '').toUpperCase() === 'S' ? ORDER_SIDE.SELL : ORDER_SIDE.BUY);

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
  if (!v) throw BrokerError.validation(`Kotak Neo does not support the "${p}" product type.`, { product: p }, broker);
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
  if (!v) throw BrokerError.validation(`Kotak Neo does not support the "${t}" order type.`, { orderType: t }, broker);
  return v;
}
const fromOrderType = (t) => ORDER_TYPE_FROM[String(t || '').toUpperCase()] || null;

const toValidity = (v) => (String(v || '').toUpperCase() === VALIDITY.IOC ? cfg.VALIDITY.IOC : cfg.VALIDITY.DAY);
const fromValidity = (v) => (String(v || '').toUpperCase() === 'IOC' ? VALIDITY.IOC : VALIDITY.DAY);

// ── Status ──────────────────────────────────────────────────────────
function fromOrderStatus(status, { filledQty = 0, qty = 0 } = {}) {
  const st = String(status || '').toLowerCase().trim();
  if (st === 'complete' || st === 'traded' || st === 'executed') return ORDER_STATUS.FILLED;
  if (st.includes('reject')) return ORDER_STATUS.REJECTED;
  if (st.includes('cancel')) return ORDER_STATUS.CANCELLED;
  if (st === 'open' || st === 'modified' || st.includes('trigger')) {
    return filledQty > 0 && filledQty < qty ? ORDER_STATUS.PARTIALLY_FILLED : ORDER_STATUS.EXCHANGE_ACCEPTED;
  }
  if (st === 'put order req received' || st === 'pending' || st === 'new') return ORDER_STATUS.BROKER_ACCEPTED;
  return ORDER_STATUS.BROKER_ACCEPTED;
}

// ── Row normalizers ─────────────────────────────────────────────────
function toOrder(row) {
  if (!row) return null;
  const qty = n(row.qty);
  const filled = n(row.fldQty);
  return normalize.order({
    orderId: row.nOrdNo,
    exchangeOrderId: row.exOrdId,
    clientOrderId: row.GuiOrdId || row.tag,
    symbol: row.trdSym,
    exchange: fromSegment(row.exSeg),
    side: fromTransactionType(row.trnsTp),
    qty,
    filledQty: filled,
    price: n(row.prc),
    triggerPrice: n(row.trgPrc),
    averagePrice: n(row.avgPrc),
    orderType: fromOrderType(row.prcTp),
    productType: fromProduct(row.prod),
    validity: fromValidity(row.dur),
    status: fromOrderStatus(row.ordSt, { filledQty: filled, qty }),
    statusMessage: s(row.rejRsn),
    securityId: s(row.tok),
    createdAt: row.ordDtTm,
    updatedAt: row.exTm || row.ordDtTm,
    raw: row,
  });
}

function toPosition(row) {
  if (!row) return null;
  // Neo reports flat (intraday) and carry-forward legs separately; the net
  // position is the sum of both sides.
  const buy = n(row.flBuyQty) + n(row.cfBuyQty);
  const sell = n(row.flSellQty) + n(row.cfSellQty);
  const net = buy - sell;
  const side = net > 0 ? ORDER_SIDE.BUY : net < 0 ? ORDER_SIDE.SELL : 'FLAT';
  const buyAmt = n(row.buyAmt) + n(row.cfBuyAmt);
  const sellAmt = n(row.sellAmt) + n(row.cfSellAmt);
  // Average price of the OPEN side — a long is priced by its buys, a short by
  // its sells. Using the wrong leg would misreport every short position.
  const avg = net > 0 ? (buy ? buyAmt / buy : 0) : net < 0 ? (sell ? sellAmt / sell : 0) : 0;
  const ltp = n(row.stkPrc ?? row.ltp);
  const multiplier = n(row.multiplier, 1) || 1;
  return normalize.position({
    symbol: row.trdSym,
    exchange: fromSegment(row.exSeg),
    side,
    qty: Math.abs(net),
    averagePrice: avg,
    // Neo does not send a P&L field; derive it from the open exposure.
    pnl: ltp && net ? (net > 0 ? (ltp - avg) * net : (avg - ltp) * Math.abs(net)) * multiplier : 0,
    product: fromProduct(row.prod),
    securityId: s(row.tok),
    lastPrice: ltp,
    buyQty: buy,
    sellQty: sell,
    multiplier,
    raw: row,
  });
}

function toHolding(row) {
  if (!row) return null;
  const qty = n(row.quantity);
  const avg = n(row.averagePrice);
  const ltp = n(row.closingPrice ?? row.mktValue);
  return normalize.holding({
    symbol: row.displaySymbol || row.symbol,
    quantity: qty,
    averagePrice: avg,
    currentPrice: ltp,
    pnl: ltp ? (ltp - avg) * qty : 0,
    exchange: fromSegment(row.exchangeSegment),
    isin: s(row.instrumentToken ? null : row.isin) || s(row.isin),
    securityId: s(row.instrumentToken),
    raw: row,
  });
}

function toFunds(data) {
  const d = (data && (data.data || data)) || {};
  const available = n(d.Net ?? d.net);
  const used = n(d.MarginUsed ?? d.marginUsed);
  return normalize.funds({
    availableCash: available,
    utilizedMargin: used,
    totalBalance: available + used,
    openingBalance: n(d.OpeningBalance ?? d.CollateralValue),
    collateral: n(d.CollateralValue ?? d.collateralValue),
    withdrawableBalance: n(d.AdhocMargin ?? available),
    realizedPnl: n(d.RealizedMTM ?? d.realizedMTM),
    unrealizedPnl: n(d.UnrealizedMTM ?? d.unrealizedMTM),
    spanMargin: n(d.SpanMarginPrsnt),
    exposureMargin: n(d.ExposureMarginPrsnt),
    currency: 'INR',
    raw: d,
  });
}

function toTrade(row) {
  if (!row) return null;
  return normalize.trade({
    tradeId: row.flId || row.nOrdNo,
    orderId: row.nOrdNo,
    exchangeOrderId: row.exOrdId,
    clientOrderId: s(row.GuiOrdId),
    symbol: row.trdSym,
    exchange: fromSegment(row.exSeg),
    side: fromTransactionType(row.trnsTp),
    qty: n(row.fldQty ?? row.qty),
    price: n(row.avgPrc ?? row.prc),
    productType: fromProduct(row.prod),
    securityId: s(row.tok),
    tradedAt: row.exTm || row.ordDtTm,
    raw: row,
  });
}

// ── Request builders ────────────────────────────────────────────────
/**
 * The `jData` payload for a Neo order. `tradingSymbol` is the exchange symbol
 * (e.g. "SBIN-EQ") resolved by SymbolResolver.
 */
function toPlaceOrderJData(req, { tradingSymbol }) {
  const es = toSegment(req.exchange);
  const pt = toOrderType(req.orderType);
  const needsPrice = pt === cfg.ORDER_TYPE.LIMIT || pt === cfg.ORDER_TYPE.SL;
  const needsTrigger = pt === cfg.ORDER_TYPE.SL || pt === cfg.ORDER_TYPE.SL_M;

  if (needsPrice && !(n(req.price) > 0)) {
    throw BrokerError.validation(`A ${req.orderType} order needs a limit price.`, { orderType: req.orderType }, BROKER);
  }
  if (needsTrigger && !(n(req.triggerPrice) > 0)) {
    throw BrokerError.validation(`A ${req.orderType} order needs a trigger price.`, { orderType: req.orderType }, BROKER);
  }

  return {
    am: req.amo ? 'YES' : 'NO',
    dq: String(Math.trunc(n(req.disclosedQty))),
    es,
    // Market-protection percentage; 0 means no protection band.
    mp: '0',
    pc: toProduct(req.productType, req.exchange),
    pf: 'N',
    pr: String(needsPrice ? n(req.price) : 0),
    pt,
    qt: String(Math.trunc(n(req.qty))),
    rt: toValidity(req.validity),
    tp: String(needsTrigger ? n(req.triggerPrice) : 0),
    ts: tradingSymbol,
    tt: toTransactionType(req.side),
    // Echoed back as GuiOrdId so a retry can be reconciled.
    ...(req.clientOrderId ? { ig: String(req.clientOrderId).slice(0, 20) } : {}),
  };
}

function toModifyOrderJData(req, { tradingSymbol, exchange, productType }) {
  return {
    tk: String(req.securityId || ''),
    mp: '0',
    pc: toProduct(productType || PRODUCT_TYPE.INTRADAY, exchange),
    dd: 'NA',
    dq: String(Math.trunc(n(req.disclosedQty))),
    vd: toValidity(req.validity),
    ts: tradingSymbol,
    tp: String(n(req.triggerPrice)),
    pr: String(n(req.price)),
    pt: toOrderType(req.orderType || ORDER_TYPE.LIMIT),
    qt: String(Math.trunc(n(req.qty))),
    no: String(req.orderId),
    es: toSegment(exchange),
  };
}

module.exports = {
  toSegment, fromSegment,
  toTransactionType, fromTransactionType,
  toProduct, fromProduct,
  toOrderType, fromOrderType,
  toValidity, fromValidity,
  fromOrderStatus,
  toOrder, toPosition, toHolding, toFunds, toTrade,
  toPlaceOrderJData, toModifyOrderJData,
  isDerivative,
};
