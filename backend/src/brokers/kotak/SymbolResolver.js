/**
 * Kotak Neo symbol resolver.
 *
 * Neo places orders against the exchange trading symbol (`ts`), e.g. "SBIN-EQ"
 * on NSE cash, and carries the numeric token only on modify. The "-EQ" series
 * rule is the same one the Noren and Alice Blue adapters apply.
 */
const catalog = require('../../services/broker/instrumentCatalog.service');
const { BrokerError } = require('../base/BrokerError');
const { EXCHANGE } = require('../constants');
const mappers = require('./mappers');

const BROKER = 'KOTAK';
const KNOWN_SERIES = /-(EQ|BE|BZ|SM|ST)$/i;

function toTradingSymbol(symbol, exchange) {
  const sym = String(symbol || '').trim().toUpperCase();
  const ex = String(exchange || '').toUpperCase();
  if (mappers.isDerivative(ex) || ex === EXCHANGE.BSE) return sym;
  if (ex === EXCHANGE.NSE) return KNOWN_SERIES.test(sym) ? sym : `${sym}-EQ`;
  return sym;
}

async function resolve(req = {}) {
  const symbol = String(req.symbol || '').trim().toUpperCase();
  if (!symbol) throw BrokerError.validation('symbol is required.', null, BROKER);
  const exchange = req.exchange ? String(req.exchange).toUpperCase() : EXCHANGE.NSE;

  // Neo validates the trading symbol itself, so a catalogue miss is not fatal —
  // the metadata is enrichment only.
  const inst = await catalog.lookup({ symbol, exchange }).catch(() => null);
  return {
    tradingSymbol: toTradingSymbol(symbol, exchange),
    symbol,
    exchange,
    securityId: (inst && inst.instrumentToken) || null,
    lotSize: inst ? inst.lotSize : null,
    tickSize: inst ? inst.tickSize : null,
    freezeQty: inst ? inst.freezeQty : null,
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

module.exports = { resolve, resolveMany, toTradingSymbol, clearCache: () => catalog.clearCache() };
