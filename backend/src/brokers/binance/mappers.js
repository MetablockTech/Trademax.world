/**
 * Binance ⇄ platform translation. Binance symbols are joined ("BTCUSDT"); the
 * platform uses "BTCUSD", so "...USD" resolves to the configured quote asset
 * (USDT). Spot has no positions — balances become holdings + funds.
 */
const cfg = require('./config');
const normalize = require('../base/normalize');
const { ORDER_SIDE, ORDER_TYPE, VALIDITY, ORDER_STATUS } = require('../constants');

const n = normalize.coerce.num;

/** "BTCUSD" → "BTCUSDT" (Binance symbol). Already-joined symbols pass through. */
function toBinanceSymbol(symbol) {
  let s = String(symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (/USDT$|USDC$|BUSD$/.test(s)) return s;
  if (/USD$/.test(s)) return s.replace(/USD$/, cfg.QUOTE_ASSET);
  return s;
}
/** "BTCUSDT" → "BTCUSD" for display back on the platform. */
function fromBinanceSymbol(sym) {
  const s = String(sym || '').toUpperCase();
  return s.replace(/USDT$|USDC$|BUSD$/, 'USD');
}

function fromBinanceStatus(st) {
  switch (String(st || '').toUpperCase()) {
    case 'FILLED': return ORDER_STATUS.FILLED;
    case 'PARTIALLY_FILLED': return ORDER_STATUS.PARTIALLY_FILLED;
    case 'CANCELED': case 'CANCELLED': case 'EXPIRED': case 'REJECTED': return st === 'REJECTED' ? ORDER_STATUS.REJECTED : ORDER_STATUS.CANCELLED;
    case 'NEW': case 'PENDING_NEW': return ORDER_STATUS.EXCHANGE_ACCEPTED;
    default: return ORDER_STATUS.BROKER_ACCEPTED;
  }
}
function fromBinanceType(t) {
  const st = String(t || '').toUpperCase();
  if (st.startsWith('LIMIT')) return ORDER_TYPE.LIMIT;
  if (st.startsWith('STOP')) return ORDER_TYPE.SL;
  return ORDER_TYPE.MARKET;
}

/** Platform order → Binance /order query params. */
function toNewOrderParams(req) {
  const symbol = req.securityId || toBinanceSymbol(req.symbol);
  const side = req.side === ORDER_SIDE.SELL ? 'SELL' : 'BUY';
  const qty = Math.abs(n(req.qty));
  const isLimit = req.orderType === ORDER_TYPE.LIMIT;
  const isStop = req.orderType === ORDER_TYPE.SL || req.orderType === ORDER_TYPE.SL_M;

  const p = { symbol, side, quantity: qty };
  if (isStop && n(req.triggerPrice) > 0) {
    p.type = cfg.ORDER_TYPE.STOP_LOSS_LIMIT;
    p.stopPrice = n(req.triggerPrice);
    p.price = n(req.price) || n(req.triggerPrice);
    p.timeInForce = cfg.TIME_IN_FORCE.GTC;
  } else if (isLimit) {
    p.type = cfg.ORDER_TYPE.LIMIT;
    p.price = n(req.price);
    p.timeInForce = req.validity === VALIDITY.IOC ? cfg.TIME_IN_FORCE.IOC : cfg.TIME_IN_FORCE.GTC;
  } else {
    p.type = cfg.ORDER_TYPE.MARKET;
  }
  if (req.clientOrderId) p.newClientOrderId = String(req.clientOrderId).slice(0, 36);
  return p;
}

function toOrder(row) {
  if (!row) return null;
  const filled = n(row.executedQty);
  return normalize.order({
    orderId: row.orderId, clientOrderId: row.clientOrderId,
    symbol: fromBinanceSymbol(row.symbol), exchange: 'CRYPTO',
    side: row.side, qty: n(row.origQty), filledQty: filled,
    price: n(row.price), triggerPrice: n(row.stopPrice), averagePrice: filled ? n(row.cummulativeQuoteQty) / filled : 0,
    orderType: fromBinanceType(row.type), validity: row.timeInForce === 'IOC' ? VALIDITY.IOC : VALIDITY.DAY,
    status: fromBinanceStatus(row.status), createdAt: row.time, updatedAt: row.updateTime, raw: row,
  });
}

function toTrade(row) {
  if (!row) return null;
  return normalize.trade({
    tradeId: row.id, orderId: row.orderId, symbol: fromBinanceSymbol(row.symbol), exchange: 'CRYPTO',
    side: row.isBuyer ? ORDER_SIDE.BUY : ORDER_SIDE.SELL, qty: n(row.qty), price: n(row.price),
    charges: n(row.commission), tradedAt: row.time, raw: row,
  });
}

/** Binance /account balances → funds (quote asset) + holdings (non-zero coins). */
function toFunds(account, priceMap = {}) {
  const balances = (account && account.balances) || [];
  const quote = cfg.QUOTE_ASSET;
  const q = balances.find((b) => b.asset === quote) || {};
  // Total balance = quote cash + mark value of every other asset in quote terms.
  let total = n(q.free) + n(q.locked);
  for (const b of balances) {
    if (b.asset === quote) continue;
    const amt = n(b.free) + n(b.locked);
    if (amt <= 0) continue;
    const px = priceMap[`${b.asset}${quote}`];
    if (px) total += amt * px;
  }
  return normalize.funds({
    availableCash: n(q.free), utilizedMargin: n(q.locked), totalBalance: +total.toFixed(2),
    withdrawableBalance: n(q.free), currency: quote === 'USDT' ? 'USDT' : quote, raw: account,
  });
}

/** Non-zero coin balances → holdings (spot has no leveraged positions). */
function toHoldings(account, priceMap = {}) {
  const balances = (account && account.balances) || [];
  const quote = cfg.QUOTE_ASSET;
  return balances
    .map((b) => ({ b, amt: n(b.free) + n(b.locked) }))
    .filter((x) => x.amt > 0 && x.b.asset !== quote)
    .map(({ b, amt }) => {
      const sym = `${b.asset}${quote}`;
      const px = priceMap[sym] || 0;
      return normalize.holding({
        symbol: fromBinanceSymbol(sym), exchange: 'CRYPTO', quantity: amt, averagePrice: 0,
        currentPrice: px, currentValue: +(amt * px).toFixed(2), raw: b,
      });
    });
}

module.exports = {
  toBinanceSymbol, fromBinanceSymbol, fromBinanceStatus, fromBinanceType,
  toNewOrderParams, toOrder, toTrade, toFunds, toHoldings,
};
