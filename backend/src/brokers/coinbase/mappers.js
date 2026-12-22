/**
 * Coinbase ⇄ platform translation. Products are "BTC-USD"; the platform's
 * "BTCUSD" maps to "<base>-<quote>". Spot has no positions — account balances
 * become holdings + funds.
 */
const cfg = require('./config');
const normalize = require('../base/normalize');
const { ORDER_SIDE, ORDER_TYPE, ORDER_STATUS } = require('../constants');

const n = normalize.coerce.num;

/** "BTCUSD" → "BTC-USD" (Coinbase product_id). */
function toProduct(symbol) {
  const s = String(symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (symbol && String(symbol).includes('-')) return String(symbol).toUpperCase();
  const q = cfg.QUOTE_ASSET; // USD
  if (s.endsWith(q)) return `${s.slice(0, s.length - q.length)}-${q}`;
  if (s.endsWith('USDT')) return `${s.slice(0, -4)}-USDT`;
  if (s.endsWith('USD')) return `${s.slice(0, -3)}-USD`;
  return s;
}
/** "BTC-USD" → "BTCUSD". */
const fromProduct = (p) => String(p || '').toUpperCase().replace('-', '');

function fromStatus(st) {
  switch (String(st || '').toUpperCase()) {
    case 'FILLED': return ORDER_STATUS.FILLED;
    case 'OPEN': return ORDER_STATUS.EXCHANGE_ACCEPTED;
    case 'CANCELLED': case 'CANCELED': case 'EXPIRED': return ORDER_STATUS.CANCELLED;
    case 'FAILED': case 'REJECTED': return ORDER_STATUS.REJECTED;
    case 'PENDING': case 'QUEUED': return ORDER_STATUS.PENDING;
    default: return ORDER_STATUS.BROKER_ACCEPTED;
  }
}

/** Platform order → Coinbase order body (nested order_configuration). */
function toPlaceOrderBody(req) {
  const productId = req.securityId || toProduct(req.symbol);
  const side = req.side === ORDER_SIDE.SELL ? 'SELL' : 'BUY';
  const base = String(Math.abs(n(req.qty)));
  const isLimit = req.orderType === ORDER_TYPE.LIMIT;

  const order_configuration = isLimit
    ? { limit_limit_gtc: { base_size: base, limit_price: String(n(req.price)) } }
    : { market_market_ioc: { base_size: base } };

  return {
    client_order_id: String(req.clientOrderId || `px-${Date.now()}`).slice(0, 40),
    product_id: productId,
    side,
    order_configuration,
  };
}

// Read base_size/limit_price out of whichever order_configuration variant is set.
function _cfgOf(order) {
  const c = (order && order.order_configuration) || {};
  const v = c.limit_limit_gtc || c.limit_limit_gtd || c.market_market_ioc || c.stop_limit_stop_limit_gtc || {};
  const type = (c.limit_limit_gtc || c.limit_limit_gtd) ? ORDER_TYPE.LIMIT
    : (c.stop_limit_stop_limit_gtc) ? ORDER_TYPE.SL : ORDER_TYPE.MARKET;
  return { size: n(v.base_size), price: n(v.limit_price), type };
}

function toOrder(order) {
  if (!order) return null;
  const cfgv = _cfgOf(order);
  return normalize.order({
    orderId: order.order_id, clientOrderId: order.client_order_id,
    symbol: fromProduct(order.product_id), exchange: 'CRYPTO',
    side: order.side, qty: cfgv.size || n(order.filled_size), filledQty: n(order.filled_size),
    price: cfgv.price, averagePrice: n(order.average_filled_price), orderType: cfgv.type,
    status: fromStatus(order.status), createdAt: order.created_time, updatedAt: order.last_fill_time || order.created_time, raw: order,
  });
}

/** Coinbase accounts[] → funds (quote cash + total) using a product→price map. */
function toFunds(accounts, priceMap = {}) {
  const quote = cfg.QUOTE_ASSET;
  let cash = 0; let held = 0; let total = 0;
  for (const a of (accounts || [])) {
    const cur = a.currency;
    const avail = n(a.available_balance && a.available_balance.value);
    const hold = n(a.hold && a.hold.value);
    if (cur === quote) { cash += avail; held += hold; total += avail + hold; continue; }
    const px = priceMap[`${cur}-${quote}`];
    if (px) total += (avail + hold) * px;
  }
  return normalize.funds({
    availableCash: +cash.toFixed(2), utilizedMargin: +held.toFixed(2), totalBalance: +total.toFixed(2),
    withdrawableBalance: +cash.toFixed(2), currency: quote, raw: accounts,
  });
}

function toHoldings(accounts, priceMap = {}) {
  const quote = cfg.QUOTE_ASSET;
  return (accounts || [])
    .map((a) => ({ a, amt: n(a.available_balance && a.available_balance.value) + n(a.hold && a.hold.value) }))
    .filter((x) => x.amt > 0 && x.a.currency !== quote)
    .map(({ a, amt }) => {
      const px = priceMap[`${a.currency}-${quote}`] || 0;
      return normalize.holding({
        symbol: `${a.currency}${quote}`, exchange: 'CRYPTO', quantity: amt, averagePrice: 0,
        currentPrice: px, currentValue: +(amt * px).toFixed(2), raw: a,
      });
    });
}

module.exports = { toProduct, fromProduct, fromStatus, toPlaceOrderBody, toOrder, toFunds, toHoldings };
