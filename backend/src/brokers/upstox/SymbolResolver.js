/**
 * Upstox symbol resolver.
 *
 * Upstox never accepts a ticker on an order — every instrument is addressed by
 * an `instrument_key`, which is `<segment>|<identifier>`:
 *
 *   NSE_EQ|INE002A01018     cash equity — identifier is the ISIN
 *   NSE_FO|54321            derivatives — identifier is the numeric token
 *
 * Rows imported by services/upstoxFeed.js already carry a pre-computed
 * `upstoxKey`; that is preferred. Otherwise the key is rebuilt from the
 * catalogue, which is why an un-imported symbol fails loudly here rather than
 * being sent to Upstox as something it cannot parse.
 */
const catalog = require('../../services/broker/instrumentCatalog.service');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const { EXCHANGE } = require('../constants');
const cfg = require('./config');

const BROKER = 'UPSTOX';

const SEGMENT_REVERSE = Object.entries(cfg.SEGMENT).reduce((acc, [ours, theirs]) => {
  acc[theirs] = ours;
  return acc;
}, {});

/** Upstox segment (or plain exchange) → our exchange label. */
const toExchangeLabel = (seg) => {
  const s = String(seg || '').toUpperCase();
  return SEGMENT_REVERSE[s] || s || null;
};

/** Derivatives are keyed by numeric token; cash by ISIN. */
const DERIVATIVE_EXCHANGES = ['NFO', 'BFO', 'MCX', 'CDS', 'BCD'];

/**
 * @param {object} req { symbol, exchange, instrumentKey? }
 * @returns {Promise<{instrumentKey, symbol, exchange, ...metadata}>}
 */
async function resolve(req = {}) {
  const symbol = String(req.symbol || '').trim().toUpperCase();
  if (!symbol && !req.instrumentKey) throw BrokerError.validation('symbol is required.', null, BROKER);
  const exchange = req.exchange ? String(req.exchange).toUpperCase() : EXCHANGE.NSE;

  // An explicit key from the caller wins — nothing to look up.
  if (req.instrumentKey) {
    return { instrumentKey: String(req.instrumentKey), symbol, exchange, securityId: null, lotSize: null, tickSize: null, freezeQty: null };
  }

  const inst = await catalog.lookup({ symbol, exchange, provider: BROKER }).catch(() => null);
  const segment = cfg.SEGMENT[exchange];
  if (!segment) {
    throw BrokerError.validation(`Upstox does not support the "${exchange}" exchange.`, { exchange }, BROKER);
  }

  let instrumentKey = inst && inst.upstoxKey ? inst.upstoxKey : null;
  if (!instrumentKey && inst) {
    const identifier = DERIVATIVE_EXCHANGES.includes(exchange) ? inst.instrumentToken : inst.isin;
    if (identifier) instrumentKey = `${segment}|${identifier}`;
  }

  if (!instrumentKey) {
    throw new BrokerError(
      ERROR_CODE.SYMBOL_NOT_FOUND,
      `"${symbol}" has no Upstox instrument key on ${exchange}. Import Upstox instruments (or the ISIN) for this symbol first.`,
      { broker: BROKER, details: { symbol, exchange } }
    );
  }

  return {
    instrumentKey,
    symbol,
    exchange,
    securityId: (inst && inst.instrumentToken) || null,
    isin: (inst && inst.isin) || null,
    segment: (inst && inst.segment) || null,
    category: (inst && inst.category) || null,
    lotSize: inst ? inst.lotSize : null,
    tickSize: inst ? inst.tickSize : null,
    freezeQty: inst ? inst.freezeQty : null,
    upperCircuit: inst ? inst.upperCircuit : null,
    lowerCircuit: inst ? inst.lowerCircuit : null,
  };
}

async function resolveMany(list = []) {
  const out = [];
  for (const item of list) {
    try {
      out.push({ ok: true, ...(await resolve(item)) });
    } catch (err) {
      out.push({ ok: false, symbol: item && item.symbol, exchange: item && item.exchange, error: BrokerError.from(err, BROKER).message });
    }
  }
  return out;
}

module.exports = { resolve, resolveMany, toExchangeLabel, clearCache: () => catalog.clearCache() };
