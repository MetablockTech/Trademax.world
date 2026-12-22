/**
 * IG Markets broker descriptor (forex / CFD).
 */
const IgAdapter = require('./IgAdapter');
const IgAuthProvider = require('./auth/IgAuthProvider');
const config = require('./config');
const { BROKER, MARKET, AUTH_MODE, CAPABILITY } = require('../constants');

module.exports = {
  code: BROKER.IG,
  name: 'IG Markets',
  website: 'https://www.ig.com',
  description: 'Trade forex & CFDs through your own IG account (IG REST API).',
  markets: [MARKET.FOREX],
  createAdapter: (ctx) => new IgAdapter(ctx),
  authProviders: { [AUTH_MODE.MANUAL]: (ctx) => new IgAuthProvider(ctx) },
  capabilities: {
    [CAPABILITY.PLACE_ORDER]: true, [CAPABILITY.MODIFY_ORDER]: false, [CAPABILITY.CANCEL_ORDER]: true,
    [CAPABILITY.POSITIONS]: true, [CAPABILITY.HOLDINGS]: false, [CAPABILITY.FUNDS]: true,
    [CAPABILITY.ORDERS]: true, [CAPABILITY.HISTORY]: true, [CAPABILITY.QUOTES]: false, [CAPABILITY.MARKET_STATUS]: true,
    [CAPABILITY.ORDER_STREAM]: false, [CAPABILITY.TICK_STREAM]: false, [CAPABILITY.OAUTH]: false,
  },
  rateLimits: config.RATE_LIMITS,
  config: { supportedMarkets: ['FOREX'], tokenValidityNote: 'IG session tokens expire after ~6 hours — reconnect periodically.' },
};
