/**
 * Alice Blue symbol resolver.
 *
 * Alice Blue orders reference a numeric `symbol_id` (the exchange token) PLUS
 * the exchange trading symbol, so both are resolved from the platform
 * catalogue. Cash equity carries the NSE "-EQ" series suffix, the same rule the
 * Noren brokers use.
 */
const catalog = require('../../services/broker/instrumentCatalog.service');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const { EXCHANGE } = require('../constants');
const mappers = require('./mappers');

const BROKER = 'ALICE_BLUE';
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

  const inst = await catalog.lookup({ symbol, exchange }).catch(() => null);
  const symbolId = inst && inst.instrumentToken;
  if (!symbolId) {
    // Unlike Kite, Alice Blue cannot resolve a ticker on its own — without the
    // numeric token the order cannot be built at all, so fail here with a
    // message that says what to do about it.
    throw new BrokerError(
      ERROR_CODE.SYMBOL_NOT_FOUND,
      `"${symbol}" has no exchange token on ${exchange}. Import instruments for this exchange before trading it on Alice Blue.`,
      { broker: BROKER, details: { symbol, exchange } }
    );
  }

  return {
    symbolId: String(symbolId),
    tradingSymbol: toTradingSymbol(symbol, exchange),
    symbol,
    exchange,
    securityId: String(symbolId),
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

module.exports = { resolve, resolveMany, toTradingSymbol, clearCache: () => catalog.clearCache() };
