/**
 * Noren symbol resolver — shared by every Noren broker.
 *
 * Noren places orders against `tsym`, the EXCHANGE trading symbol, which is not
 * the same string the rest of the platform uses:
 *
 *   platform  RELIANCE          →  NSE tsym  RELIANCE-EQ
 *   platform  RELIANCE          →  BSE tsym  RELIANCE
 *   platform  NIFTY24JUN24000CE →  NFO tsym  NIFTY24JUN24000CE   (unchanged)
 *
 * The `-EQ` series suffix is NSE-cash-only. Appending it on BSE or on a
 * derivative would make the broker reject the order as an unknown scrip, so the
 * rule is applied narrowly and never to a symbol that already carries a series.
 *
 * Metadata (lot size, tick, freeze qty) is enriched best-effort from the
 * platform instrument catalogue — the same source the other Indian adapters use.
 */
const catalog = require('../../services/broker/instrumentCatalog.service');
const { BrokerError } = require('../base/BrokerError');
const { EXCHANGE } = require('../constants');
const mappers = require('./mappers');

// NSE cash series that already identify the segment — never double-suffix.
const KNOWN_SERIES = /-(EQ|BE|BZ|SM|ST|IQ|GB|GS|N[0-9]+)$/i;

/**
 * Build the Noren `tsym` for a platform symbol on a given exchange.
 * Exported so tests and the quote path share exactly one rule.
 */
function toTsym(symbol, exchange) {
  const sym = String(symbol || '').trim().toUpperCase();
  const ex = String(exchange || '').toUpperCase();
  if (!sym) return sym;
  // Derivatives and BSE cash use the exchange symbol verbatim.
  if (mappers.isDerivative(ex) || ex === EXCHANGE.BSE) return sym;
  if (ex === EXCHANGE.NSE) return KNOWN_SERIES.test(sym) ? sym : `${sym}-EQ`;
  return sym;
}

/** Strip the series suffix so a broker row maps back onto a platform symbol. */
function fromTsym(tsym) {
  return String(tsym || '').trim().toUpperCase().replace(/-EQ$/i, '');
}

/**
 * @param {object} req { symbol, exchange }
 * @param {string} broker broker code, for error attribution
 */
async function resolve(req = {}, broker = null) {
  const symbol = String(req.symbol || '').trim().toUpperCase();
  if (!symbol) throw BrokerError.validation('symbol is required.', null, broker);
  const exchange = req.exchange ? String(req.exchange).toUpperCase() : EXCHANGE.NSE;

  const inst = await catalog.lookup({ symbol, exchange }).catch(() => null);

  return {
    // Noren identifies the contract by tsym; the numeric token is only needed
    // for quotes, so a catalogue miss still lets an order through.
    tsym: toTsym(symbol, exchange),
    securityId: (inst && inst.instrumentToken) || null,
    symbol,
    exchange,
    segment: (inst && inst.segment) || null,
    category: (inst && inst.category) || null,
    lotSize: inst ? inst.lotSize : null,
    tickSize: inst ? inst.tickSize : null,
    freezeQty: inst ? inst.freezeQty : null,
    upperCircuit: inst ? inst.upperCircuit : null,
    lowerCircuit: inst ? inst.lowerCircuit : null,
  };
}

async function resolveMany(list = [], broker = null) {
  const out = [];
  for (const item of list) {
    try {
      out.push({ ok: true, ...(await resolve(item, broker)) });
    } catch (err) {
      out.push({ ok: false, symbol: item && item.symbol, exchange: item && item.exchange, error: BrokerError.from(err, broker).message });
    }
  }
  return out;
}

module.exports = { resolve, resolveMany, toTsym, fromTsym, clearCache: () => catalog.clearCache() };
