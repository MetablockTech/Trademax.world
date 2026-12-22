/**
 * Spec-driven translation between the platform and any spot-crypto exchange.
 *
 * Symbols are the only genuinely fiddly part. The platform speaks "BTCUSD";
 * exchanges spell the same pair four different ways (BTCUSDT, BTC-USDT,
 * BTC_USDT, XBTUSDT), so the spec carries a separator, a quote asset and an
 * optional base-asset alias, and everything else is derived from those.
 *
 * Order STATUS is deliberately matched by token rather than by an exact
 * per-exchange table: every one of these APIs spells the same six states with
 * the same words in a different case or with a different separator, and a
 * missing entry in a per-exchange table would silently mean "accepted".
 */
const normalize = require('../base/normalize');
const { ORDER_SIDE, ORDER_TYPE, VALIDITY, ORDER_STATUS } = require('../constants');

const n = normalize.coerce.num;

// Quote assets the platform's "…USD" symbols may already be written as.
const QUOTES = ['USDT', 'USDC', 'BUSD', 'USD'];

/** "BTCUSD" → the exchange's spelling ("BTC-USDT", "XBTUSDT", …). */
function toExchangeSymbol(spec, symbol) {
  const raw = String(symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!raw) return '';
  const quote = spec.quote();
  const hit = QUOTES.find((q) => raw.endsWith(q));
  let base = hit ? raw.slice(0, -hit.length) : raw;
  // Some exchanges spell a base asset differently (Kraken: BTC → XBT).
  if (spec.baseAlias && spec.baseAlias[base]) base = spec.baseAlias[base];
  return `${base}${spec.sep}${quote}`;
}

/** The exchange's spelling → "BTCUSD" for display on the platform. */
function fromExchangeSymbol(spec, symbol) {
  let s = String(symbol || '').toUpperCase();
  if (spec.sep) s = s.split(spec.sep).join('');
  const hit = QUOTES.find((q) => s.endsWith(q));
  let base = hit ? s.slice(0, -hit.length) : s;
  if (spec.baseAlias) {
    const back = Object.entries(spec.baseAlias).find(([, v]) => v === base);
    if (back) [base] = back;
  }
  return `${base}USD`;
}

function toStatus(raw) {
  const s = String(raw || '').toUpperCase().replace(/[\s_-]/g, '');
  if (/^PARTIAL|PARTIALLYFILLED/.test(s)) return ORDER_STATUS.PARTIALLY_FILLED;
  if (/^FILLED|^CLOSED|^DONE|^FULLYFILLED/.test(s)) return ORDER_STATUS.FILLED;
  if (/^REJECT/.test(s)) return ORDER_STATUS.REJECTED;
  if (/^CANCEL|^EXPIRED/.test(s)) return ORDER_STATUS.CANCELLED;
  if (/^NEW|^OPEN|^ACTIVE|^LIVE|^PENDING|^UNTRIGGERED|^INIT|^SUBMITTED/.test(s)) return ORDER_STATUS.EXCHANGE_ACCEPTED;
  return ORDER_STATUS.BROKER_ACCEPTED;
}

function toType(raw) {
  const s = String(raw || '').toUpperCase();
  if (s.includes('STOP')) return ORDER_TYPE.SL;
  if (s.includes('LIMIT')) return ORDER_TYPE.LIMIT;
  return ORDER_TYPE.MARKET;
}

/** Platform order request → the neutral shape every spec's build.newOrder takes. */
function toOrderIntent(spec, req) {
  const isStop = req.orderType === ORDER_TYPE.SL || req.orderType === ORDER_TYPE.SL_M;
  const isLimit = req.orderType === ORDER_TYPE.LIMIT;
  return {
    symbol: req.securityId || toExchangeSymbol(spec, req.symbol),
    side: req.side === ORDER_SIDE.SELL ? 'SELL' : 'BUY',
    type: isStop ? 'STOP' : (isLimit ? 'LIMIT' : 'MARKET'),
    qty: Math.abs(n(req.qty)),
    price: n(req.price),
    trigger: n(req.triggerPrice),
    clientOrderId: req.clientOrderId || null,
  };
}

/** One raw exchange order row → the unified Order shape. */
function toOrder(spec, raw) {
  if (!raw) return null;
  const r = spec.parse.order(raw);
  if (!r) return null;
  const filled = n(r.filledQty);
  return normalize.order({
    orderId: r.orderId, clientOrderId: r.clientOrderId,
    symbol: fromExchangeSymbol(spec, r.symbol), exchange: 'CRYPTO',
    side: String(r.side || '').toUpperCase().startsWith('S') ? ORDER_SIDE.SELL : ORDER_SIDE.BUY,
    qty: n(r.qty), filledQty: filled,
    price: n(r.price), triggerPrice: n(r.triggerPrice),
    averagePrice: n(r.avgPrice) || n(r.price),
    orderType: toType(r.type), validity: VALIDITY.DAY,
    status: toStatus(r.status), createdAt: r.createdAt, updatedAt: r.updatedAt,
    raw,
  });
}

/**
 * Balances → funds. Spot has no margin: the quote asset is the cash line and
 * every other coin is valued at its last price to give a portfolio total.
 */
function toFunds(spec, balances, priceMap = {}) {
  const quote = spec.quote();
  const q = balances.find((b) => b.asset === quote) || { free: 0, locked: 0 };
  let total = n(q.free) + n(q.locked);
  for (const b of balances) {
    if (b.asset === quote) continue;
    const amt = n(b.free) + n(b.locked);
    if (amt <= 0) continue;
    const px = priceMap[`${b.asset}${spec.sep}${quote}`];
    if (px) total += amt * px;
  }
  return normalize.funds({
    availableCash: n(q.free), utilizedMargin: n(q.locked),
    totalBalance: +total.toFixed(2), withdrawableBalance: n(q.free),
    currency: quote, raw: { balances: balances.length },
  });
}

/** Non-zero coin balances → holdings (spot has no leveraged positions). */
function toHoldings(spec, balances, priceMap = {}) {
  const quote = spec.quote();
  return balances
    .map((b) => ({ b, amt: n(b.free) + n(b.locked) }))
    .filter((x) => x.amt > 0 && x.b.asset !== quote)
    .map(({ b, amt }) => {
      const exSym = `${b.asset}${spec.sep}${quote}`;
      const px = priceMap[exSym] || 0;
      return normalize.holding({
        symbol: fromExchangeSymbol(spec, exSym), exchange: 'CRYPTO',
        quantity: amt, averagePrice: 0, currentPrice: px,
        currentValue: +(amt * px).toFixed(2), raw: b,
      });
    });
}

module.exports = {
  toExchangeSymbol, fromExchangeSymbol, toStatus, toType,
  toOrderIntent, toOrder, toFunds, toHoldings,
};
