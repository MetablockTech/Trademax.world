/**
 * OANDA ⇄ platform translation. Forex conventions: instruments are "EUR_USD",
 * order size is signed UNITS (buy +, sell −). Platform quantity → units via
 * config.UNITS_PER_LOT.
 */
const cfg = require('./config');
const normalize = require('../base/normalize');
const { ORDER_SIDE, ORDER_TYPE, VALIDITY, ORDER_STATUS } = require('../constants');

const n = normalize.coerce.num;
const s = normalize.coerce.str;

/** "EURUSD" → "EUR_USD" (OANDA instrument format). */
function toOandaInstrument(symbol) {
  const raw = String(symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (raw.includes('_')) return raw;
  if (raw.length === 6) return `${raw.slice(0, 3)}_${raw.slice(3)}`;
  return raw;
}
const fromOandaInstrument = (inst) => String(inst || '').replace('_', '');

const fromUnitsSide = (units) => (Number(units) < 0 ? ORDER_SIDE.SELL : ORDER_SIDE.BUY);

function fromOrderType(t) {
  const st = String(t || '').toUpperCase();
  if (st === 'LIMIT') return ORDER_TYPE.LIMIT;
  if (st === 'STOP' || st === 'MARKET_IF_TOUCHED') return ORDER_TYPE.SL_M;
  return ORDER_TYPE.MARKET;
}

function fromOrderState(state) {
  const st = String(state || '').toUpperCase();
  if (st === 'FILLED') return ORDER_STATUS.FILLED;
  if (st === 'CANCELLED') return ORDER_STATUS.CANCELLED;
  if (st === 'PENDING' || st === 'TRIGGERED') return ORDER_STATUS.EXCHANGE_ACCEPTED;
  return ORDER_STATUS.BROKER_ACCEPTED;
}

/** Platform order → OANDA order-create body. */
function toPlaceOrderBody(req) {
  const instrument = toOandaInstrument(req.symbol);
  const magnitude = Math.abs(Math.trunc(n(req.qty) * cfg.UNITS_PER_LOT));
  const units = String(req.side === ORDER_SIDE.SELL ? -magnitude : magnitude);
  const isLimit = req.orderType === ORDER_TYPE.LIMIT;
  const isStop = req.orderType === ORDER_TYPE.SL || req.orderType === ORDER_TYPE.SL_M;

  const order = { instrument, units, type: isLimit ? cfg.ORDER_TYPE.LIMIT : isStop ? cfg.ORDER_TYPE.STOP : cfg.ORDER_TYPE.MARKET };
  if (order.type === cfg.ORDER_TYPE.MARKET) {
    order.timeInForce = req.validity === VALIDITY.IOC ? cfg.TIME_IN_FORCE.IOC : cfg.TIME_IN_FORCE.FOK;
    order.positionFill = 'DEFAULT';
  } else {
    order.price = String(n(req.price) || n(req.triggerPrice));
    order.timeInForce = cfg.TIME_IN_FORCE.GTC;
  }
  // SL/TP attached to the resulting trade.
  if (n(req.stopLoss) > 0) order.stopLossOnFill = { price: String(n(req.stopLoss)) };
  if (n(req.takeProfit) > 0) order.takeProfitOnFill = { price: String(n(req.takeProfit)) };
  if (req.clientOrderId) order.clientExtensions = { id: String(req.clientOrderId).slice(0, 40), tag: 'platform' };
  return { order };
}

// ── Row normalizers ──
function toOrder(row) {
  if (!row) return null;
  return normalize.order({
    orderId: row.id, clientOrderId: row.clientExtensions && row.clientExtensions.id,
    symbol: fromOandaInstrument(row.instrument), side: fromUnitsSide(row.units),
    qty: Math.abs(n(row.units)), filledQty: row.state === 'FILLED' ? Math.abs(n(row.units)) : 0,
    price: n(row.price), triggerPrice: n(row.price), orderType: fromOrderType(row.type),
    validity: row.timeInForce === 'IOC' ? VALIDITY.IOC : VALIDITY.DAY,
    status: fromOrderState(row.state), createdAt: row.createTime, updatedAt: row.createTime, raw: row,
  });
}

/** OANDA openPositions row → one or two normalized positions (long/short). */
function toPositions(row) {
  if (!row) return [];
  const out = [];
  const inst = fromOandaInstrument(row.instrument);
  const push = (leg, side) => {
    const units = Math.abs(n(leg && leg.units));
    if (!units) return;
    out.push(normalize.position({
      symbol: inst, exchange: 'FOREX', side, qty: units, averagePrice: n(leg.averagePrice),
      pnl: n(leg.unrealizedPL) + n(row.pl), product: 'FOREX', lastPrice: 0,
      realizedPnl: n(leg.pl || row.pl), unrealizedPnl: n(leg.unrealizedPL), raw: row,
    }));
  };
  push(row.long, ORDER_SIDE.BUY);
  push(row.short, ORDER_SIDE.SELL);
  return out;
}

function toTrade(row) {
  if (!row) return null;
  return normalize.trade({
    tradeId: row.id, orderId: row.orderID, symbol: fromOandaInstrument(row.instrument),
    exchange: 'FOREX', side: fromUnitsSide(row.initialUnits || row.currentUnits),
    qty: Math.abs(n(row.initialUnits || row.currentUnits)), price: n(row.price),
    charges: n(row.financing), tradedAt: row.openTime, raw: row,
  });
}

function toFunds(summary) {
  const a = (summary && (summary.account || summary)) || {};
  return normalize.funds({
    availableCash: n(a.marginAvailable), utilizedMargin: n(a.marginUsed), totalBalance: n(a.balance),
    withdrawableBalance: n(a.withdrawableBalance ?? a.marginAvailable), unrealizedPnl: n(a.unrealizedPL),
    realizedPnl: n(a.pl), currency: s(a.currency, 'USD'), raw: summary,
  });
}

function toQuote(price) {
  if (!price) return null;
  const bid = price.bids && price.bids[0] ? n(price.bids[0].price) : 0;
  const ask = price.asks && price.asks[0] ? n(price.asks[0].price) : 0;
  return normalize.quote({
    symbol: fromOandaInstrument(price.instrument), exchange: 'FOREX',
    lastPrice: bid && ask ? (bid + ask) / 2 : (bid || ask), bid, ask,
    timestamp: price.time, raw: price,
  });
}

module.exports = {
  toOandaInstrument, fromOandaInstrument, fromOrderType, fromOrderState,
  toPlaceOrderBody, toOrder, toPositions, toTrade, toFunds, toQuote,
};
