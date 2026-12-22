/**
 * OANDA broker descriptor (forex / CFD). `markets: ['FOREX']` tells the router
 * to send forex orders here — so a user with OANDA + an Indian broker gets each
 * order routed to the right one automatically.
 */
const OandaAdapter = require('./OandaAdapter');
const OandaAuthProvider = require('./auth/OandaAuthProvider');
const config = require('./config');
const { BROKER, MARKET, AUTH_MODE, CAPABILITY } = require('../constants');

module.exports = {
  code: BROKER.OANDA,
  name: 'OANDA',
  website: 'https://www.oanda.com',
  description: 'Trade forex & CFDs through your own OANDA account (v20 API).',
  markets: [MARKET.FOREX],
  createAdapter: (ctx) => new OandaAdapter(ctx),
  authProviders: { [AUTH_MODE.MANUAL]: (ctx) => new OandaAuthProvider(ctx) },
  capabilities: {
    [CAPABILITY.PLACE_ORDER]: true, [CAPABILITY.MODIFY_ORDER]: true, [CAPABILITY.CANCEL_ORDER]: true,
    [CAPABILITY.POSITIONS]: true, [CAPABILITY.HOLDINGS]: false, [CAPABILITY.FUNDS]: true,
    [CAPABILITY.ORDERS]: true, [CAPABILITY.HISTORY]: true, [CAPABILITY.QUOTES]: true, [CAPABILITY.MARKET_STATUS]: true,
    [CAPABILITY.ORDER_STREAM]: false, [CAPABILITY.TICK_STREAM]: false, [CAPABILITY.OAUTH]: false,
  },
  rateLimits: config.RATE_LIMITS,
  config: { supportedMarkets: ['FOREX'], tokenValidityNote: 'OANDA API tokens are long-lived (revoke from the OANDA dashboard).' },
};
