/**
 * Indian exchange session status — identical for every Indian broker.
 *
 * None of the Indian broker APIs expose a reliable market-status endpoint, so
 * every adapter answers `marketStatus()` from the platform's own trading
 * calendar (services/marketHours). That made the same 15 lines appear in each
 * adapter; it lives here once instead, so a calendar or holiday fix lands for
 * all brokers at the same time.
 */
const normalize = require('./normalize');
const marketHours = require('../../services/marketHours');
const { EXCHANGE, EXCHANGE_SESSION_KEY } = require('../constants');

// The segments a retail Indian broker actually routes to.
const DEFAULT_SEGMENTS = [EXCHANGE.NSE, EXCHANGE.BSE, EXCHANGE.NFO, EXCHANGE.MCX];

/**
 * @param {string} [exchange] limit to one segment; omit for the usual four
 * @param {string[]} [segments] override the default segment list
 * @returns {Array<object>} normalize.marketStatus(...)[]
 */
function indianMarketStatus(exchange, segments = DEFAULT_SEGMENTS) {
  const list = exchange ? [String(exchange).toUpperCase()] : segments;
  return list.map((ex) => {
    const session = marketHours.getSession(EXCHANGE_SESSION_KEY[ex] || ex);
    return normalize.marketStatus({
      exchange: ex,
      state: session.state,
      isOpen: session.isOpen,
      opensAt: session.opensAt,
      closesAt: session.closesAt,
      reason: session.reason,
      timezone: 'Asia/Kolkata',
    });
  });
}

module.exports = { indianMarketStatus, DEFAULT_SEGMENTS };
