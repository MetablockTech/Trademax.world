/**
 * 5paisa symbol resolver.
 *
 * 5paisa addresses an instrument by numeric `ScripCode` on an
 * (Exchange, ExchangeType) venue — there is no way to place an order by ticker,
 * so a catalogue miss is fatal and says so.
 */
const catalog = require('../../services/broker/instrumentCatalog.service');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const { EXCHANGE } = require('../constants');

const BROKER = 'FIVEPAISA';

async function resolve(req = {}) {
  const symbol = String(req.symbol || '').trim().toUpperCase();
  if (!symbol) throw BrokerError.validation('symbol is required.', null, BROKER);
  const exchange = req.exchange ? String(req.exchange).toUpperCase() : EXCHANGE.NSE;

  const inst = await catalog.lookup({ symbol, exchange }).catch(() => null);
  const scripCode = inst && inst.instrumentToken;
  if (!scripCode) {
    throw new BrokerError(
      ERROR_CODE.SYMBOL_NOT_FOUND,
      `"${symbol}" has no scrip code on ${exchange}. Import instruments for this exchange before trading it on 5paisa.`,
      { broker: BROKER, details: { symbol, exchange } }
    );
  }

  return {
    scripCode: String(scripCode),
    symbol,
    exchange,
    securityId: String(scripCode),
    lotSize: inst.lotSize,
    tickSize: inst.tickSize,
    freezeQty: inst.freezeQty,
  };
}

async function resolveMany(list = []) {
  const out = [];
  for (const item of list) {
    try { out.push({ ok: true, ...(await resolve(item)) }); }
    catch (err) { out.push({ ok: false, symbol: item && item.symbol, exchange: item && item.exchange, error: BrokerError.from(err, BROKER).message }); }
  }
  return out;
}

module.exports = { resolve, resolveMany, clearCache: () => catalog.clearCache() };
