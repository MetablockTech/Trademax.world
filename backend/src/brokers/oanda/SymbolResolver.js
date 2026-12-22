/**
 * OANDA symbol resolver — forex trades the pair directly (no numeric token),
 * so this just validates the symbol and lets the mapper convert EURUSD→EUR_USD.
 */
const { BrokerError } = require('../base/BrokerError');
const BROKER = 'OANDA';

async function resolve(req = {}) {
  const symbol = String(req.symbol || '').trim().toUpperCase();
  if (!symbol) throw BrokerError.validation('symbol is required.', null, BROKER);
  return { securityId: null, symbol, exchange: 'FOREX', segment: null, category: 'FOREX', lotSize: null, tickSize: null };
}

async function resolveMany(list = []) {
  const out = [];
  for (const item of list) {
    try { out.push({ ok: true, ...(await resolve(item)) }); }
    catch (err) { out.push({ ok: false, symbol: item && item.symbol, error: BrokerError.from(err, BROKER).message }); }
  }
  return out;
}

module.exports = { resolve, resolveMany, clearCache: () => {} };
