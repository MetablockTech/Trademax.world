/**
 * Zerodha symbol resolver — intentionally light. Kite places orders by
 * tradingsymbol + exchange (no numeric token), so there's nothing to look up
 * for order placement; Kite validates the symbol itself. We still enrich from
 * the platform catalogue (best-effort) for lot size / circuit metadata.
 */
const catalog = require('../../services/broker/instrumentCatalog.service');
const { BrokerError } = require('../base/BrokerError');
const { EXCHANGE } = require('../constants');

const BROKER = 'ZERODHA';

async function resolve(req = {}) {
  const symbol = String(req.symbol || '').trim().toUpperCase();
  const exchange = req.exchange ? String(req.exchange).toUpperCase() : EXCHANGE.NSE;
  if (!symbol) throw BrokerError.validation('symbol is required.', null, BROKER);

  const inst = await catalog.lookup({ symbol, exchange }).catch(() => null);
  return {
    securityId: (inst && inst.instrumentToken) || null, // informational; Kite doesn't need it for orders
    symbol, exchange, segment: (inst && inst.segment) || null, category: (inst && inst.category) || null,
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
