/**
 * IG Markets ⇄ platform translation. IG references instruments by "epic",
 * trades in contracts, and splits open positions vs working (pending) orders.
 */
const cfg = require('./config');
const normalize = require('../base/normalize');
const { ORDER_SIDE, ORDER_TYPE, VALIDITY, ORDER_STATUS } = require('../constants');

const n = normalize.coerce.num;
const s = normalize.coerce.str;

const toDirection = (side) => (String(side).toUpperCase() === ORDER_SIDE.SELL ? 'SELL' : 'BUY');
const fromDirection = (d) => (String(d || '').toUpperCase() === 'SELL' ? ORDER_SIDE.SELL : ORDER_SIDE.BUY);

function toOrderType(t) {
  const st = String(t || '').toUpperCase();
  if (st === ORDER_TYPE.LIMIT) return cfg.ORDER_TYPE.LIMIT;
  if (st === ORDER_TYPE.SL || st === ORDER_TYPE.SL_M) return cfg.ORDER_TYPE.STOP;
  return cfg.ORDER_TYPE.MARKET;
}
function fromOrderType(t) {
  const st = String(t || '').toUpperCase();
  if (st === 'LIMIT') return ORDER_TYPE.LIMIT;
  if (st === 'STOP') return ORDER_TYPE.SL_M;
  return ORDER_TYPE.MARKET;
}
function fromStatus(st) {
  const u = String(st || '').toUpperCase();
  if (u === 'ACCEPTED' || u === 'OPEN' || u === 'FILLED') return ORDER_STATUS.EXCHANGE_ACCEPTED;
  if (u === 'REJECTED') return ORDER_STATUS.REJECTED;
  if (u === 'DELETED' || u === 'CANCELLED') return ORDER_STATUS.CANCELLED;
  return ORDER_STATUS.BROKER_ACCEPTED;
}

/** Platform order → IG place-position body (market/otc). */
function toPlaceOrderBody(req, epic, currencyCode) {
  const isMarket = req.orderType === ORDER_TYPE.MARKET;
  const body = {
    epic, expiry: '-', direction: toDirection(req.side), size: String(n(req.qty)),
    orderType: toOrderType(req.orderType), guaranteedStop: false, forceOpen: true,
    currencyCode: currencyCode || 'USD',
  };
  if (isMarket) body.timeInForce = req.validity === VALIDITY.IOC ? cfg.TIME_IN_FORCE.EXECUTE_AND_ELIMINATE : cfg.TIME_IN_FORCE.FILL_OR_KILL;
  else { body.level = String(n(req.price) || n(req.triggerPrice)); body.timeInForce = cfg.TIME_IN_FORCE.GOOD_TILL_CANCELLED; }
  if (n(req.stopLoss) > 0) body.stopLevel = String(n(req.stopLoss));
  if (n(req.takeProfit) > 0) body.limitLevel = String(n(req.takeProfit));
  return body;
}

/** IG /positions row → normalized position. */
function toPosition(row) {
  if (!row) return null;
  const p = row.position || row;
  const m = row.market || {};
  return normalize.position({
    symbol: (m.instrumentName || m.epic || '').toUpperCase(), exchange: 'FOREX',
    side: fromDirection(p.direction), qty: n(p.size), averagePrice: n(p.level || p.openLevel),
    pnl: n(p.pnl || row.pnl), product: 'CFD', securityId: s(p.dealId), lastPrice: n(m.bid || m.offer),
    raw: row,
  });
}

/** IG /workingorders row → normalized order. */
function toWorkingOrder(row) {
  if (!row) return null;
  const w = row.workingOrderData || row;
  const m = row.marketData || {};
  return normalize.order({
    orderId: w.dealId, symbol: (m.instrumentName || w.epic || '').toUpperCase(), exchange: 'FOREX',
    side: fromDirection(w.direction), qty: n(w.orderSize || w.size), price: n(w.orderLevel || w.level),
    orderType: fromOrderType(w.orderType), validity: w.timeInForce && w.timeInForce.includes('CANCEL') ? VALIDITY.DAY : VALIDITY.DAY,
    status: ORDER_STATUS.EXCHANGE_ACCEPTED, securityId: s(w.dealId), createdAt: w.createdDateUTC, raw: row,
  });
}

function toFunds(account) {
  const bal = (account && account.balance) || {};
  return normalize.funds({
    availableCash: n(bal.available), utilizedMargin: n(bal.deposit), totalBalance: n(bal.balance),
    unrealizedPnl: n(bal.profitLoss), currency: s(account && account.currency, 'USD'), raw: account,
  });
}

module.exports = { toDirection, fromDirection, toOrderType, fromOrderType, fromStatus, toPlaceOrderBody, toPosition, toWorkingOrder, toFunds };
