/**
 * IG symbol resolver. IG trades by "epic" (e.g. CS.D.EURUSD.MINI.IP), which is
 * resolved from the plain symbol via IG's markets search. The search needs an
 * authed request, so the actual lookup lives in the adapter (which holds the
 * HTTP client) and is cached here per process.
 */
const { BrokerError } = require('../base/BrokerError');
const BROKER = 'IG';

const _epicCache = new Map(); // SYMBOL → epic

const cacheGet = (symbol) => _epicCache.get(String(symbol).toUpperCase());
const cacheSet = (symbol, epic) => { if (epic) _epicCache.set(String(symbol).toUpperCase(), epic); };

async function resolve(req = {}) {
  const symbol = String(req.symbol || '').trim().toUpperCase();
  if (!symbol) throw BrokerError.validation('symbol is required.', null, BROKER);
  // epic (if a caller already knows it) may be passed as securityId.
  const epic = req.securityId || cacheGet(symbol) || null;
  return { securityId: epic, symbol, exchange: 'FOREX', epic };
}

module.exports = { resolve, cacheGet, cacheSet, clearCache: () => _epicCache.clear() };
