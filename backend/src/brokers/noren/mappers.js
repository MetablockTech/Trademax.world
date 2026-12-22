/**
 * Noren ⇄ platform translation, shared by every Noren broker.
 *
 * Noren speaks in single letters (trantype:'B', prd:'I', prctyp:'SL-MKT') and
 * reports quantities/prices as strings. Everything here converts between that
 * and the platform vocabulary in `brokers/constants.js`, so no Noren spelling
 * ever escapes this file.
 */
const cfg = require('./config');
const normalize = require('../base/normalize');
const { BrokerError } = require('../base/BrokerError');
const { ORDER_SIDE, ORDER_TYPE, PRODUCT_TYPE, VALIDITY, ORDER_STATUS } = require('../constants');

const n = normalize.coerce.num;
const s = normalize.coerce.str;

// Segments where a "delivery" product is meaningless — carry-forward is NRML.
const DERIVATIVE_SEGMENTS = ['NFO', 'BFO', 'MCX', 'CDS', 'BCD'];
const isDerivative = (exchange) => DERIVATIVE_SEGMENTS.includes(String(exchange || '').toUpperCase());

// ── Exchange ────────────────────────────────────────────────────────
function toExchange(ex, broker) {
  const e = String(ex || '').toUpperCase();
  if (cfg.EXCHANGE[e]) return e;
  throw BrokerError.validation(`${broker || 'This broker'} does not support the "${ex}" exchange.`, { exchange: ex }, broker);
}
const fromExchange = (ex) => String(ex || '').toUpperCase() || null;

// ── Side ────────────────────────────────────────────────────────────
const toTransactionType = (side) =>
  (String(side).toUpperCase() === ORDER_SIDE.SELL ? cfg.TRANSACTION_TYPE.SELL : cfg.TRANSACTION_TYPE.BUY);
const fromTransactionType = (t) =>
  (String(t || '').toUpperCase() === cfg.TRANSACTION_TYPE.SELL ? ORDER_SIDE.SELL : ORDER_SIDE.BUY);

// ── Product ─────────────────────────────────────────────────────────
const PRODUCT_TO = {
  [PRODUCT_TYPE.DELIVERY]: cfg.PRODUCT.CNC,
  [PRODUCT_TYPE.INTRADAY]: cfg.PRODUCT.MIS,
  [PRODUCT_TYPE.MARGIN]: cfg.PRODUCT.NRML,
  [PRODUCT_TYPE.CO]: cfg.PRODUCT.COVER,
  [PRODUCT_TYPE.BO]: cfg.PRODUCT.BRACKET,
};
const PRODUCT_FROM = {
  C: PRODUCT_TYPE.DELIVERY,
  I: PRODUCT_TYPE.INTRADAY,
  M: PRODUCT_TYPE.MARGIN,
  H: PRODUCT_TYPE.CO,
  B: PRODUCT_TYPE.BO,
};

function toProduct(p, exchange, broker) {
  const key = String(p || '').toUpperCase();
  // Noren has no MTF product — say so rather than silently booking delivery.
  if (key === PRODUCT_TYPE.MTF) {
    throw BrokerError.validation(`${broker || 'This broker'} does not offer MTF through its API.`, { product: p }, broker);
  }
  // A cash-style DELIVERY on a derivatives segment is really carry-forward.
  if (isDerivative(exchange) && key === PRODUCT_TYPE.DELIVERY) return cfg.PRODUCT.NRML;
  const v = PRODUCT_TO[key];
  if (!v) throw BrokerError.validation(`${broker || 'This broker'} does not support the "${p}" product type.`, { product: p }, broker);
  return v;
}
const fromProduct = (p) => PRODUCT_FROM[String(p || '').toUpperCase()] || null;

// ── Order type ──────────────────────────────────────────────────────
const ORDER_TYPE_TO = {
  [ORDER_TYPE.MARKET]: cfg.PRICE_TYPE.MARKET,
  [ORDER_TYPE.LIMIT]: cfg.PRICE_TYPE.LIMIT,
  [ORDER_TYPE.SL]: cfg.PRICE_TYPE.SL_LIMIT,
  [ORDER_TYPE.SL_M]: cfg.PRICE_TYPE.SL_MARKET,
};
const ORDER_TYPE_FROM = {
  MKT: ORDER_TYPE.MARKET,
  LMT: ORDER_TYPE.LIMIT,
  'SL-LMT': ORDER_TYPE.SL,
  'SL-MKT': ORDER_TYPE.SL_M,
};
function toOrderType(t, broker) {
  const v = ORDER_TYPE_TO[String(t || '').toUpperCase()];
  if (!v) throw BrokerError.validation(`${broker || 'This broker'} does not support the "${t}" order type.`, { orderType: t }, broker);
  return v;
}
const fromOrderType = (t) => ORDER_TYPE_FROM[String(t || '').toUpperCase()] || null;

// ── Validity ────────────────────────────────────────────────────────
const toRetention = (v) => (String(v || '').toUpperCase() === VALIDITY.IOC ? cfg.RETENTION.IOC : cfg.RETENTION.DAY);
const fromRetention = (v) => (String(v || '').toUpperCase() === 'IOC' ? VALIDITY.IOC : VALIDITY.DAY);

// ── Status ──────────────────────────────────────────────────────────
/**
 * Noren `status` → platform lifecycle status. Noren has no PARTIALLY_FILLED
 * state: a partly-filled order stays OPEN with `fillshares` climbing, so the
 * fill counts decide it.
 */
function fromOrderStatus(status, { filledQty = 0, qty = 0 } = {}) {
  const st = String(status || '').toUpperCase().replace(/\s+/g, '_');
  if (st === 'COMPLETE') return ORDER_STATUS.FILLED;
  if (st === 'REJECTED' || st === 'INVALID') return ORDER_STATUS.REJECTED;
  if (st === 'CANCELED' || st === 'CANCELLED') return ORDER_STATUS.CANCELLED;
  if (st === 'OPEN' || st === 'TRIGGER_PENDING' || st === 'REPLACED') {
    if (filledQty > 0 && filledQty < qty) return ORDER_STATUS.PARTIALLY_FILLED;
    return ORDER_STATUS.EXCHANGE_ACCEPTED;
  }
  if (st === 'PENDING' || st === 'PUT_ORDER_REQ_RECEIVED') return ORDER_STATUS.BROKER_ACCEPTED;
  return ORDER_STATUS.BROKER_ACCEPTED;
}

/**
 * Noren timestamps look like "12-06-2024 09:15:03" (DD-MM-YYYY), which
 * `new Date()` either rejects or misreads as MM-DD. Reorder to ISO first.
 */
function parseTime(v) {
  const str = s(v);
  if (!str) return null;
  const m = str.match(/^(\d{2})-(\d{2})-(\d{4})\s+(\d{2}:\d{2}:\d{2})$/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}T${m[4]}`;
  return str;
}

// ── Row normalizers ─────────────────────────────────────────────────
function toOrder(row) {
  if (!row) return null;
  const qty = n(row.qty);
  const filled = n(row.fillshares);
  return normalize.order({
    orderId: row.norenordno,
    exchangeOrderId: row.exchordid,
    clientOrderId: row.remarks,
    symbol: row.tsym,
    exchange: fromExchange(row.exch),
    side: fromTransactionType(row.trantype),
    qty,
    filledQty: filled,
    price: n(row.prc),
    triggerPrice: n(row.trgprc),
    averagePrice: n(row.avgprc),
    orderType: fromOrderType(row.prctyp),
    productType: fromProduct(row.prd),
    validity: fromRetention(row.ret),
    status: fromOrderStatus(row.status, { filledQty: filled, qty }),
    statusMessage: s(row.rejreason),
    securityId: s(row.token),
    createdAt: parseTime(row.norentm || row.ordenttm),
    updatedAt: parseTime(row.exch_tm || row.norentm || row.ordenttm),
    raw: row,
  });
}

function toPosition(row) {
  if (!row) return null;
  const net = n(row.netqty);
  const side = net > 0 ? ORDER_SIDE.BUY : net < 0 ? ORDER_SIDE.SELL : 'FLAT';
  return normalize.position({
    symbol: row.tsym,
    exchange: fromExchange(row.exch),
    side,
    qty: Math.abs(net),
    averagePrice: n(row.netavgprc || row.netupldprc),
    // urmtom = unrealized mark-to-market, rpnl = realized. Their sum is what
    // the portfolio screen shows as this position's P&L.
    pnl: n(row.urmtom) + n(row.rpnl),
    product: fromProduct(row.prd),
    securityId: s(row.token),
    lastPrice: n(row.lp),
    realizedPnl: n(row.rpnl),
    unrealizedPnl: n(row.urmtom),
    buyQty: n(row.daybuyqty) + n(row.cfbuyqty),
    sellQty: n(row.daysellqty) + n(row.cfsellqty),
    multiplier: n(row.mult, 1) || 1,
    raw: row,
  });
}

/**
 * Noren holdings nest the instrument in `exch_tsym[]` — one entry per exchange
 * the ISIN trades on (NSE + BSE). The NSE listing is preferred so the symbol
 * matches what the rest of the platform quotes.
 */
function toHolding(row) {
  if (!row) return null;
  const listings = Array.isArray(row.exch_tsym) ? row.exch_tsym : [];
  const listing = listings.find((x) => String(x.exch).toUpperCase() === 'NSE') || listings[0] || {};
  // Total holding = demat + pool + BTST (not-yet-delivered).
  const qty = n(row.holdqty) + n(row.npoadqty) + n(row.btstqty);
  const avg = n(row.upldprc);
  const ltp = n(row.lp);
  return normalize.holding({
    symbol: listing.tsym,
    quantity: qty,
    averagePrice: avg,
    currentPrice: ltp,
    // Only claim a P&L when a live price is actually present — otherwise every
    // holding would render as a 100% loss.
    pnl: ltp ? (ltp - avg) * qty : 0,
    exchange: fromExchange(listing.exch),
    isin: s(row.isin),
    securityId: s(listing.token),
    availableQty: n(row.holdqty) - n(row.usedqty),
    collateralQty: n(row.colqty || row.brkcolqty),
    t1Qty: n(row.btstqty),
    raw: row,
  });
}

/**
 * `/Limits` → normalized funds.
 *
 * Noren reports components rather than a headline number: what can actually be
 * deployed is (cash + payin + collateral + uncleared) − (used margin + payout).
 */
function toFunds(row) {
  const d = row || {};
  const cash = n(d.cash);
  const payin = n(d.payin);
  const payout = n(d.payout);
  const collateral = n(d.brkcollamt);
  const uncleared = n(d.unclearedcash);
  const used = n(d.marginused);
  const total = cash + payin + collateral + uncleared;
  return normalize.funds({
    availableCash: total - used - payout,
    utilizedMargin: used,
    totalBalance: total,
    openingBalance: cash,
    collateral,
    withdrawableBalance: Math.max(0, cash - used),
    realizedPnl: n(d.rpnl),
    unrealizedPnl: n(d.urmtom),
    spanMargin: n(d.span),
    exposureMargin: n(d.expo),
    currency: 'INR',
    raw: d,
  });
}

function toTrade(row) {
  if (!row) return null;
  return normalize.trade({
    tradeId: s(row.flid) || s(row.norenordno),
    orderId: row.norenordno,
    exchangeOrderId: row.exchordid,
    clientOrderId: s(row.remarks),
    symbol: row.tsym,
    exchange: fromExchange(row.exch),
    side: fromTransactionType(row.trantype),
    qty: n(row.flqty || row.fillshares || row.qty),
    price: n(row.flprc || row.prc),
    productType: fromProduct(row.prd),
    securityId: s(row.token),
    tradedAt: parseTime(row.fltm || row.exch_tm || row.norentm),
    raw: row,
  });
}

function toQuote(row) {
  if (!row) return null;
  return normalize.quote({
    symbol: row.tsym,
    exchange: fromExchange(row.exch),
    lastPrice: n(row.lp),
    open: n(row.o),
    high: n(row.h),
    low: n(row.l),
    close: n(row.c),
    bid: n(row.bp1),
    ask: n(row.sp1),
    volume: n(row.v),
    oi: n(row.oi),
    securityId: s(row.token),
    raw: row,
  });
}

// ── Request builders ────────────────────────────────────────────────
/**
 * `/PlaceOrder` jData. `uid`/`actid` come from the session; `tsym` is the
 * broker's exchange trading symbol resolved by SymbolResolver.
 */
function toPlaceOrderParams(req, { uid, actid, tsym, exchange, broker }) {
  const exch = toExchange(exchange, broker);
  const jData = {
    uid,
    actid: actid || uid,
    exch,
    tsym,
    qty: String(Math.trunc(n(req.qty))),
    prc: String(n(req.price)),
    prd: toProduct(req.productType, exch, broker),
    trantype: toTransactionType(req.side),
    prctyp: toOrderType(req.orderType, broker),
    ret: toRetention(req.validity),
    ordersource: cfg.SOURCE,
  };
  if (n(req.triggerPrice) > 0) jData.trgprc = String(n(req.triggerPrice));
  if (n(req.disclosedQty) > 0) jData.dscqty = String(Math.trunc(n(req.disclosedQty)));
  // `remarks` is echoed back on the order-book row, so our idempotency key
  // rides there and a retry can be reconciled against what the broker has.
  if (req.clientOrderId) jData.remarks = String(req.clientOrderId).slice(0, 40);
  if (req.amo) jData.amo = 'Yes';
  return jData;
}

/** `/ModifyOrder` jData. Noren wants the target state, not a delta. */
function toModifyOrderParams(req, { uid, tsym, exchange, broker }) {
  const jData = { uid, norenordno: String(req.orderId), exch: toExchange(exchange, broker), tsym };
  if (req.qty != null) jData.qty = String(Math.trunc(n(req.qty)));
  if (req.price != null) jData.prc = String(n(req.price));
  if (req.triggerPrice != null) jData.trgprc = String(n(req.triggerPrice));
  if (req.orderType) jData.prctyp = toOrderType(req.orderType, broker);
  if (req.validity) jData.ret = toRetention(req.validity);
  return jData;
}

module.exports = {
  toExchange, fromExchange,
  toTransactionType, fromTransactionType,
  toProduct, fromProduct,
  toOrderType, fromOrderType,
  toRetention, fromRetention,
  fromOrderStatus, parseTime,
  toOrder, toPosition, toHolding, toFunds, toTrade, toQuote,
  toPlaceOrderParams, toModifyOrderParams,
  isDerivative,
};
