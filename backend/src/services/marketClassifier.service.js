/**
 * marketClassifier.service.js — decides an order's EXECUTION PATH.
 *
 * The single question this answers: does an order execute on the existing
 * INTERNAL engine (wallet margin + Position row) or route to the user's own
 * BROKER account (Dhan → real NSE/BSE, MetaApi → real forex — A-book)?
 *
 * This is the "central router" decision the spec asks for, kept as a small
 * pure-ish helper so the order controller stays readable and NO broker-
 * specific logic leaks into it. Adding a broker never changes this file's
 * shape — it only ever returns a broker CODE, resolved from the connection.
 *
 * THE DESTINATION IS THE CALLER'S CHOICE, NEVER INFERRED:
 *   - forceInternal (admin/simulated flows)  → INTERNAL, outranks everything.
 *   - destination !== 'BROKER' (the default) → INTERNAL, even for a user who
 *     HAS a usable connection. Connecting a broker is not standing consent to
 *     send every eligible order to a real, funded account.
 *   - destination === 'BROKER'               → the user's connection for that
 *     instrument's market. When there is none (market not eligible, or nothing
 *     connected) the result carries `requested: true` + `unavailableReason` so
 *     the caller can REFUSE the order. It must never quietly become a wallet
 *     trade: a user who picked their broker and silently got a platform
 *     position is the same class of bug in reverse.
 *
 * Until this argument existed the path was inferred from "does the user have a
 * connection", which sent Indian AND forex orders to a live broker account the
 * trader was never asked about.
 */

const { EXECUTION_PATH } = require('../config/constants');
const { MARKET } = require('../brokers/constants');

// Markets a destination='BROKER' order can actually be routed for.
//
// Crypto used to be absent, on the reasoning that there was no per-user
// crypto-broker model. There is: a user connects their own exchange account
// exactly as they connect Dhan or an MT broker, the descriptors declare
// `markets: ['CRYPTO']`, connectionForMarket resolves them like any other, and
// brokerExecution already treats crypto as a netting market and understands
// the crypto adapters' venue tag. The only thing the omission achieved was
// that a trader with Binance linked could not pick it for a BTCUSD order, on
// a platform that lists BTCUSD.
//
// A market still absent from this set is refused outright when BROKER is
// asked for — never quietly downgraded to the internal engine.
const BROKER_ELIGIBLE_MARKETS = new Set([MARKET.INDIAN, MARKET.FOREX, MARKET.CRYPTO]);

// Why a requested BROKER destination could not be honoured (machine-readable
// so the caller can phrase an error the trader can act on).
const UNAVAILABLE = {
  MARKET_NOT_SUPPORTED: 'MARKET_NOT_SUPPORTED',
  NO_BROKER_CONNECTED: 'NO_BROKER_CONNECTED',
};

const DESTINATION = { PLATFORM: 'PLATFORM', BROKER: 'BROKER' };

// Exchanges that represent the Indian broker-tradable market.
const INDIAN_EXCHANGES = new Set(['NSE', 'BSE', 'NFO', 'BFO', 'MCX', 'NCDEX', 'CDS', 'BCD']);

/** Coarse market tag for the unified Order.market field + admin filters. */
function classifyMarket(instrument) {
  if (!instrument) return null;
  if (instrument.exchange && INDIAN_EXCHANGES.has(String(instrument.exchange).toUpperCase())) return 'INDIAN';
  const cat = String(instrument.category || '').toUpperCase();
  if (cat === 'CRYPTO') return 'CRYPTO';
  if (cat === 'FOREX') return 'FOREX';
  if (cat) return cat; // STOCK / INDEX / COMMODITY (non-Indian)
  return null;
}

/** Is this instrument tradable through an Indian broker (Dhan/Upstox/…)? */
function isIndianExchange(instrument) {
  return !!(instrument && instrument.exchange && INDIAN_EXCHANGES.has(String(instrument.exchange).toUpperCase()));
}

const _internal = (market, reason) => ({
  path: EXECUTION_PATH.INTERNAL, broker: null, market, reason, requested: false, unavailableReason: null,
});

// A BROKER destination that could not be honoured. `path` stays INTERNAL so the
// shape is uniform, but `requested` + `unavailableReason` mark it as a REFUSAL —
// a caller that ignores them would silently trade the wallet instead.
const _unavailable = (market, unavailableReason, reason) => ({
  path: EXECUTION_PATH.INTERNAL, broker: null, market, reason, requested: true, unavailableReason,
});

/**
 * Resolve the execution path for an order.
 *
 * @param {object} p
 * @param {object} p.instrument                 loaded Instrument doc
 * @param {string} p.userId
 * @param {string} [p.requestedBroker]          explicit broker from the request (optional)
 * @param {boolean} [p.forceInternal]           caller override (e.g. admin/simulated) → internal
 * @param {string} [p.destination]              'PLATFORM' (default) | 'BROKER' — the user's choice
 * @returns {Promise<{ path: 'INTERNAL'|'BROKER', broker: string|null, market: string|null,
 *                     reason: string, requested: boolean, unavailableReason: string|null }>}
 */
async function resolveExecutionPath({ instrument, userId, requestedBroker, forceInternal, destination } = {}) {
  const market = classifyMarket(instrument);

  // forceInternal is a deliberate internal execution by the caller, not a
  // fallback, so it is never reported as an unavailable broker destination.
  if (forceInternal) return _internal(market, 'forced-internal');

  // The default, and the whole point of the argument: no connection lookup, no
  // inference — an order the user didn't route to their broker stays internal.
  if (String(destination || '').trim().toUpperCase() !== DESTINATION.BROKER) {
    return _internal(market, `destination=platform,market=${market || 'unknown'}`);
  }

  if (!BROKER_ELIGIBLE_MARKETS.has(market)) {
    return _unavailable(market, UNAVAILABLE.MARKET_NOT_SUPPORTED, `market=${market || 'unknown'}`);
  }

  // Route to a connected broker that executes on THIS market — an NSE order
  // finds the user's Indian broker, a EUR/USD order finds their forex broker,
  // for the same user. Lazy require avoids load-order coupling and keeps this
  // usable even when the broker module is disabled.
  let connection = null;
  try {
    const connectionService = require('./broker/brokerConnection.service');
    connection = await connectionService.connectionForMarket(userId, market, requestedBroker);
  } catch (_) {
    connection = null; // broker module unavailable → the destination is refused
  }

  if (connection && connection.broker) {
    return {
      path: EXECUTION_PATH.BROKER,
      broker: connection.broker,
      market,
      reason: `${market}+broker-connected`,
      requested: true,
      unavailableReason: null,
    };
  }

  return _unavailable(market, UNAVAILABLE.NO_BROKER_CONNECTED, `${market}+no-broker`);
}

module.exports = {
  classifyMarket,
  isIndianExchange,
  resolveExecutionPath,
  INDIAN_EXCHANGES,
  DESTINATION,
  UNAVAILABLE,
};
