/**
 * Groww broker descriptor.
 */
const GrowwAdapter = require('./GrowwAdapter');
const GrowwAuthProvider = require('./auth/GrowwAuthProvider');
const config = require('./config');
const { BROKER, MARKET, AUTH_MODE, CAPABILITY } = require('../constants');

module.exports = {
  code: BROKER.GROWW,
  name: 'Groww',
  website: 'https://groww.in',
  description: 'Trade NSE, BSE and F&O through your own Groww account.',
  markets: [MARKET.INDIAN],
  createAdapter: (ctx) => new GrowwAdapter(ctx),
  authProviders: { [AUTH_MODE.MANUAL]: (ctx) => new GrowwAuthProvider(ctx) },
  capabilities: {
    [CAPABILITY.PLACE_ORDER]: true, [CAPABILITY.MODIFY_ORDER]: true, [CAPABILITY.CANCEL_ORDER]: true,
    [CAPABILITY.POSITIONS]: true, [CAPABILITY.HOLDINGS]: true, [CAPABILITY.FUNDS]: true,
    [CAPABILITY.ORDERS]: true,
    [CAPABILITY.HISTORY]: false,
    [CAPABILITY.QUOTES]: true, [CAPABILITY.MARKET_STATUS]: true,
    [CAPABILITY.ORDER_STREAM]: false, [CAPABILITY.TICK_STREAM]: false, [CAPABILITY.OAUTH]: false,
  },
  rateLimits: config.RATE_LIMITS,
  config: {
    supportedExchanges: ['NSE', 'BSE', 'NFO', 'BFO'],
    supportedProducts: ['INTRADAY', 'DELIVERY', 'MARGIN'],
    tokenValidityNote: 'Groww API access tokens expire daily — reconnect each morning.',
  },
};
