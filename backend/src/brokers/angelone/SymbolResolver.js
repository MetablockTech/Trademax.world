/**
 * Angel One symbol → symboltoken. Angel keys orders by a numeric `symboltoken`
 * (+ the suffixed tradingsymbol). The catalogue stores that token on rows
 * imported from Angel (externalProvider: 'ANGEL', instrumentToken = symboltoken)
 * — the same rows the existing angelFeed already uses. READ-ONLY.
 */
const catalog = require('../../services/broker/instrumentCatalog.service');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const { EXCHANGE } = require('../constants');

const BROKER = 'ANGEL_ONE';
const PROVIDER = 'ANGEL';

async function resolve(req = {}) {
  const symbol = String(req.symbol || '').trim().toUpperCase();
  const exchange = req.exchange ? String(req.exchange).toUpperCase() : null;
  const explicitId = req.securityId != null && String(req.securityId).trim() !== '' ? String(req.securityId).trim() : null;
  if (!symbol && !explicitId) throw BrokerError.validation('symbol is required.', null, BROKER);

  const inst = symbol ? await catalog.lookup({ symbol, exchange, provider: PROVIDER }) : null;
  const token = inst && inst.provider === PROVIDER ? inst.instrumentToken : null;
  const securityId = explicitId || token || null;
  if (!securityId) {
    const message = inst
      ? `"${symbol}" is in the catalogue but not mapped for Angel One yet (mapped via ${inst.provider || 'another feed'}). Import the Angel scrip master.`
      : `"${symbol}"${exchange ? ` on ${exchange}` : ''} is not available for trading through Angel One.`;
    throw new BrokerError(ERROR_CODE.SYMBOL_NOT_FOUND, message, { broker: BROKER, details: { symbol, exchange, mappedProvider: inst ? inst.provider : null } });
  }

  return {
    securityId: String(securityId), symbol: symbol || (inst && inst.symbol) || null,
    exchange: exchange || (inst && inst.exchange) || EXCHANGE.NSE,
    segment: (inst && inst.segment) || null, category: (inst && inst.category) || null,
    lotSize: inst ? inst.lotSize : null, tickSize: inst ? inst.tickSize : null,
    freezeQty: inst ? inst.freezeQty : null, upperCircuit: inst ? inst.upperCircuit : null, lowerCircuit: inst ? inst.lowerCircuit : null,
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
