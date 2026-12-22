/**
 * Motilal Oswal symbol resolver.
 *
 * Motilal orders need a numeric `symboltoken` AND the instrument lot size,
 * because quantities go on the wire in lots. Both come from the platform
 * instrument catalogue; a missing lot size is a hard failure in mappers rather
 * than a guess, so it is surfaced here as-is.
 */
const catalog = require('../../services/broker/instrumentCatalog.service');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const { EXCHANGE } = require('../constants');
const mappers = require('./mappers');

const BROKER = 'MOTILAL_OSWAL';

async function resolve(req = {}) {
  const symbol = String(req.symbol || '').trim().toUpperCase();
  if (!symbol) throw BrokerError.validation('symbol is required.', null, BROKER);
  const exchange = req.exchange ? String(req.exchange).toUpperCase() : EXCHANGE.NSE;

  const inst = await catalog.lookup({ symbol, exchange }).catch(() => null);
  const symbolToken = inst && inst.instrumentToken;
  if (!symbolToken) {
    throw new BrokerError(
      ERROR_CODE.SYMBOL_NOT_FOUND,
      `"${symbol}" has no exchange token on ${exchange}. Import instruments for this exchange before trading it on Motilal Oswal.`,
      { broker: BROKER, details: { symbol, exchange } }
    );
  }

  return {
    symbolToken: String(symbolToken),
    symbol,
    exchange,
    securityId: String(symbolToken),
    // Cash equity trades in single shares; derivatives carry a real lot size.
    lotSize: inst.lotSize || (mappers.isDerivative(exchange) ? null : 1),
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
