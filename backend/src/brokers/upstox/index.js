/**
 * Upstox (API v2) broker descriptor.
 */
const UpstoxAdapter = require('./UpstoxAdapter');
const UpstoxAuthProvider = require('./auth/UpstoxAuthProvider');
const config = require('./config');
const { BROKER, MARKET, AUTH_MODE, CAPABILITY } = require('../constants');

module.exports = {
  code: BROKER.UPSTOX,
  name: 'Upstox',
  website: 'https://upstox.com',
  description: 'Trade NSE, BSE, NFO, BFO, MCX and CDS through your own Upstox account (API v2).',
  markets: [MARKET.INDIAN],
  createAdapter: (ctx) => new UpstoxAdapter(ctx),
  authProviders: {
    [AUTH_MODE.MANUAL]: (ctx) => new UpstoxAuthProvider(ctx),
  },
  capabilities: {
    [CAPABILITY.PLACE_ORDER]: true, [CAPABILITY.MODIFY_ORDER]: true, [CAPABILITY.CANCEL_ORDER]: true,
    [CAPABILITY.POSITIONS]: true, [CAPABILITY.HOLDINGS]: true, [CAPABILITY.FUNDS]: true,
    [CAPABILITY.ORDERS]: true, [CAPABILITY.HISTORY]: true, [CAPABILITY.QUOTES]: true, [CAPABILITY.MARKET_STATUS]: true,
    [CAPABILITY.ORDER_STREAM]: false, [CAPABILITY.TICK_STREAM]: false, [CAPABILITY.OAUTH]: false,
  },
  rateLimits: config.RATE_LIMITS,
  config: {
    supportedExchanges: ['NSE', 'BSE', 'NFO', 'BFO', 'MCX', 'CDS'],
    // Upstox v2 place-order has no CO/BO; F&O carry-forward is the same 'D'
    // product as delivery.
    supportedProducts: ['INTRADAY', 'DELIVERY', 'MARGIN', 'MTF'],
    tokenValidityNote: 'Upstox access tokens expire daily at 03:30 IST — reconnect each morning.',
  },
};
