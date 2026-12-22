/**
 * FYERS ⇄ platform translation (API v3).
 *
 * FYERS is the most numeric of the Indian APIs: side, order type and status are
 * all integers on the wire, and the instrument is one string ("NSE:SBIN-EQ")
 * rather than an exchange + ticker pair. All of that is confined to this file.
 */
const cfg = require('./config');
const normalize = require('../base/normalize');
const { BrokerError } = require('../base/BrokerError');
const { ORDER_SIDE, ORDER_TYPE, PRODUCT_TYPE, VALIDITY, ORDER_STATUS } = require('../constants');

const BROKER = 'FYERS';
const n = normalize.coerce.num;
const s = normalize.coerce.str;

const DERIVATIVE_EXCHANGES = ['NFO', 'BFO', 'MCX', 'CDS', 'BCD'];
const isDerivative = (ex) => DERIVATIVE_EXCHANGES.includes(String(ex || '').toUpperCase());

// ── Symbol ──────────────────────────────────────────────────────────
/**
 * Build the FYERS symbol string. Cash equity carries a `-EQ` series suffix;
 * derivatives use the contract name as-is. NFO/BFO/CDS route through their
 * parent exchange prefix (NSE/BSE), which is what cfg.EXCHANGE encodes.
 */
function toFyersSymbol(symbol, exchange) {
  const sym = String(symbol || '').trim().toUpperCase();
  const ex = String(exchange || 'NSE').toUpperCase();
  const prefix = cfg.EXCHANGE[ex];
  if (!prefix) throw BrokerError.validation(`FYERS does not support the "${exchange}" exchange.`, { exchange }, BROKER);
  if (sym.includes(':')) return sym; // already fully qualified
  const needsSeries = !isDerivative(ex) && !/-(EQ|BE|BZ|SM|ST)$/i.test(sym);
  return `${prefix}:${needsSeries ? `${sym}-EQ` : sym}`;
}

/** "NSE:SBIN-EQ" → { symbol: 'SBIN', exchange: 'NSE' }. */
function fromFyersSymbol(fyersSymbol) {
  const raw = String(fyersSymbol || '').trim().toUpperCase();
  if (!raw) return { symbol: null, exchange: null };
  const [prefix, rest] = raw.includes(':') ? raw.split(':') : [null, raw];
  return { symbol: (rest || '').replace(/-EQ$/i, ''), exchange: prefix || null };
}

// ── Side ────────────────────────────────────────────────────────────
const toSide = (side) => (String(side).toUpperCase() === ORDER_SIDE.SELL ? cfg.SIDE.SELL : cfg.SIDE.BUY);
const fromSide = (v) => (n(v) === cfg.SIDE.SELL ? ORDER_SIDE.SELL : ORDER_SIDE.BUY);

// ── Product ─────────────────────────────────────────────────────────
const PRODUCT_TO = {
  [PRODUCT_TYPE.DELIVERY]: cfg.PRODUCT.CNC,
  [PRODUCT_TYPE.INTRADAY]: cfg.PRODUCT.INTRADAY,
  [PRODUCT_TYPE.MARGIN]: cfg.PRODUCT.MARGIN,
  [PRODUCT_TYPE.MTF]: cfg.PRODUCT.MTF,
  [PRODUCT_TYPE.CO]: cfg.PRODUCT.CO,
  [PRODUCT_TYPE.BO]: cfg.PRODUCT.BO,
};
const PRODUCT_FROM = {
  CNC: PRODUCT_TYPE.DELIVERY,
  INTRADAY: PRODUCT_TYPE.INTRADAY,
  MARGIN: PRODUCT_TYPE.MARGIN,
  MTF: PRODUCT_TYPE.MTF,
  CO: PRODUCT_TYPE.CO,
  BO: PRODUCT_TYPE.BO,
};
function toProduct(p, exchange, broker = BROKER) {
  const key = String(p || '').toUpperCase();
  // CNC is a cash-segment product; F&O carry-forward is MARGIN.
  if (isDerivative(exchange) && key === PRODUCT_TYPE.DELIVERY) return cfg.PRODUCT.MARGIN;
  const v = PRODUCT_TO[key];
  if (!v) throw BrokerError.validation(`FYERS does not support the "${p}" product type.`, { product: p }, broker);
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
const ORDER_TYPE_FROM = {
  [cfg.ORDER_TYPE.MARKET]: ORDER_TYPE.MARKET,
  [cfg.ORDER_TYPE.LIMIT]: ORDER_TYPE.LIMIT,
  [cfg.ORDER_TYPE.SL]: ORDER_TYPE.SL,
  [cfg.ORDER_TYPE.SL_M]: ORDER_TYPE.SL_M,
};
function toOrderType(t, broker = BROKER) {
  const v = ORDER_TYPE_TO[String(t || '').toUpperCase()];
  if (v == null) throw BrokerError.validation(`FYERS does not support the "${t}" order type.`, { orderType: t }, broker);
  return v;
}
const fromOrderType = (v) => ORDER_TYPE_FROM[n(v)] || null;

// ── Validity ────────────────────────────────────────────────────────
const toValidity = (v) => (String(v || '').toUpperCase() === VALIDITY.IOC ? cfg.VALIDITY.IOC : cfg.VALIDITY.DAY);
const fromValidity = (v) => (String(v || '').toUpperCase() === 'IOC' ? VALIDITY.IOC : VALIDITY.DAY);

// ── Status ──────────────────────────────────────────────────────────
/**
 * FYERS status is numeric. There is no partial-fill status — a partly filled
 * order sits at PENDING with `filledQty` climbing — so the counts decide.
 */
function fromOrderStatus(status, { filledQty = 0, qty = 0 } = {}) {
  switch (n(status)) {
    case cfg.STATUS.TRADED: return ORDER_STATUS.FILLED;
    case cfg.STATUS.CANCELLED: return ORDER_STATUS.CANCELLED;
    case cfg.STATUS.REJECTED: return ORDER_STATUS.REJECTED;
    case cfg.STATUS.EXPIRED: return ORDER_STATUS.EXPIRED;
    case cfg.STATUS.TRANSIT: return ORDER_STATUS.BROKER_ACCEPTED;
    case cfg.STATUS.PENDING:
      return filledQty > 0 && filledQty < qty ? ORDER_STATUS.PARTIALLY_FILLED : ORDER_STATUS.EXCHANGE_ACCEPTED;
    default: return ORDER_STATUS.BROKER_ACCEPTED;
  }
}

// ── Row normalizers ─────────────────────────────────────────────────
function toOrder(row) {
  if (!row) return null;
  const { symbol, exchange } = fromFyersSymbol(row.symbol);
  const qty = n(row.qty);
  const filled = n(row.filledQty);
  return normalize.order({
    orderId: row.id,
    exchangeOrderId: row.exchOrdId,
    clientOrderId: row.orderTag,
    symbol,
    exchange,
    side: fromSide(row.side),
    qty,
    filledQty: filled,
    pendingQty: n(row.remainingQuantity, Math.max(0, qty - filled)),
    price: n(row.limitPrice),
    triggerPrice: n(row.stopPrice),
    averagePrice: n(row.tradedPrice),
    orderType: fromOrderType(row.type),
    productType: fromProduct(row.productType),
    validity: fromValidity(row.orderValidity),
    status: fromOrderStatus(row.status, { filledQty: filled, qty }),
    statusMessage: s(row.message),
    securityId: s(row.fyToken),
    createdAt: row.orderDateTime,
    updatedAt: row.orderDateTime,
    raw: row,
  });
}

function toPosition(row) {
  if (!row) return null;
  const { symbol, exchange } = fromFyersSymbol(row.symbol);
  const net = n(row.netQty);
  const side = net > 0 ? ORDER_SIDE.BUY : net < 0 ? ORDER_SIDE.SELL : 'FLAT';
  return normalize.position({
    symbol,
    exchange,
    side,
    qty: Math.abs(net),
    averagePrice: n(row.netAvg),
    pnl: n(row.pl),
    product: fromProduct(row.productType),
    securityId: s(row.fyToken),
    lastPrice: n(row.ltp),
    realizedPnl: n(row.realized_profit),
    unrealizedPnl: n(row.unrealized_profit),
    buyQty: n(row.buyQty),
    sellQty: n(row.sellQty),
    raw: row,
  });
}

function toHolding(row) {
  if (!row) return null;
  const { symbol, exchange } = fromFyersSymbol(row.symbol);
  const qty = n(row.quantity);
  const avg = n(row.costPrice);
  const ltp = n(row.ltp);
  return normalize.holding({
    symbol,
    quantity: qty,
    averagePrice: avg,
    currentPrice: ltp,
    pnl: row.pl != null ? n(row.pl) : (ltp ? (ltp - avg) * qty : 0),
    exchange,
    isin: s(row.isin),
    securityId: s(row.fyToken),
    investedValue: n(row.costPrice) * qty,
    currentValue: n(row.marketVal),
    raw: row,
  });
}

/**
 * `/funds` → `{ fund_limit: [{ id, title, equityAmount, commodityAmount }] }`.
 *
 * FYERS reports funds as titled ROWS rather than named fields, so the values
 * are picked by title. Equity and commodity are summed: a commodity-only
 * account would otherwise show zero available.
 */
function toFunds(data) {
  const rows = (data && (data.fund_limit || data.fundLimit)) || [];
  const byTitle = (re) => {
    const row = rows.find((r) => re.test(String(r.title || '')));
    return row ? n(row.equityAmount) + n(row.commodityAmount) : 0;
  };
  const available = byTitle(/available\s*balance/i);
  const used = byTitle(/utilized|utilised/i);
  return normalize.funds({
    availableCash: available,
    utilizedMargin: used,
    totalBalance: byTitle(/total\s*balance/i) || available + used,
    openingBalance: byTitle(/opening\s*balance/i),
    collateral: byTitle(/collateral/i),
    withdrawableBalance: byTitle(/withdraw/i) || available,
    realizedPnl: byTitle(/realized|realised/i),
    currency: 'INR',
    raw: data,
  });
}

function toTrade(row) {
  if (!row) return null;
  const { symbol, exchange } = fromFyersSymbol(row.symbol);
  return normalize.trade({
    tradeId: row.id || row.tradeNumber,
    orderId: row.orderNumber,
    exchangeOrderId: row.exchangeOrderNo,
    clientOrderId: s(row.orderTag),
    symbol,
    exchange,
    side: fromSide(row.side),
    qty: n(row.tradedQty),
    price: n(row.tradePrice),
    productType: fromProduct(row.productType),
    securityId: s(row.fyToken),
    tradedAt: row.orderDateTime,
    raw: row,
  });
}

function toQuote(entry) {
  if (!entry) return null;
  const v = entry.v || entry;
  const { symbol, exchange } = fromFyersSymbol(entry.n || v.symbol);
  return normalize.quote({
    symbol,
    exchange,
    lastPrice: n(v.lp),
    open: n(v.open_price),
    high: n(v.high_price),
    low: n(v.low_price),
    close: n(v.prev_close_price),
    change: n(v.ch),
    changePercent: n(v.chp),
    bid: n(v.bid),
    ask: n(v.ask),
    volume: n(v.volume),
    securityId: s(v.fyToken),
    timestamp: v.tt ? new Date(n(v.tt) * 1000) : null,
    raw: entry,
  });
}

// ── Request builders ────────────────────────────────────────────────
function toPlaceOrderBody(req) {
  const type = toOrderType(req.orderType);
  const needsPrice = type === cfg.ORDER_TYPE.LIMIT || type === cfg.ORDER_TYPE.SL;
  const needsTrigger = type === cfg.ORDER_TYPE.SL || type === cfg.ORDER_TYPE.SL_M;

  if (needsPrice && !(n(req.price) > 0)) {
    throw BrokerError.validation(`A ${req.orderType} order needs a limit price.`, { orderType: req.orderType }, BROKER);
  }
  if (needsTrigger && !(n(req.triggerPrice) > 0)) {
    throw BrokerError.validation(`A ${req.orderType} order needs a trigger price.`, { orderType: req.orderType }, BROKER);
  }

  return {
    symbol: toFyersSymbol(req.symbol, req.exchange),
    qty: Math.trunc(n(req.qty)),
    type,
    side: toSide(req.side),
    productType: toProduct(req.productType, req.exchange),
    limitPrice: needsPrice ? n(req.price) : 0,
    stopPrice: needsTrigger ? n(req.triggerPrice) : 0,
    validity: toValidity(req.validity),
    disclosedQty: Math.trunc(n(req.disclosedQty)),
    // `offlineOrder` is the FYERS spelling of after-market.
    offlineOrder: !!req.amo,
    orderTag: req.clientOrderId ? String(req.clientOrderId).slice(0, 20) : undefined,
  };
}

function toModifyOrderBody(req) {
  const body = { id: String(req.orderId) };
  if (req.qty != null) body.qty = Math.trunc(n(req.qty));
  if (req.price != null) body.limitPrice = n(req.price);
  if (req.triggerPrice != null) body.stopPrice = n(req.triggerPrice);
  if (req.orderType) body.type = toOrderType(req.orderType);
  return body;
}

module.exports = {
  toFyersSymbol, fromFyersSymbol,
  toSide, fromSide,
  toProduct, fromProduct,
  toOrderType, fromOrderType,
  toValidity, fromValidity,
  fromOrderStatus,
  toOrder, toPosition, toHolding, toFunds, toTrade, toQuote,
  toPlaceOrderBody, toModifyOrderBody,
  isDerivative,
};
