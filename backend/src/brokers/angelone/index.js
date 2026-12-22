/**
 * Angel One broker descriptor. Registering this in `brokers/index.js` is the
 * ONLY wiring needed — routes, queue, audit, unified Order, admin, frontend all
 * discover it at runtime.
 */
const AngelAdapter = require('./AngelAdapter');
const AngelAuthProvider = require('./auth/AngelAuthProvider');
const config = require('./config');
const { BROKER, AUTH_MODE, CAPABILITY } = require('../constants');

module.exports = {
  code: BROKER.ANGEL_ONE,
  name: 'Angel One',
  website: 'https://smartapi.angelone.in',
  description: 'Trade NSE, BSE, NFO, BFO, MCX and CDS through your own Angel One account (SmartAPI).',
  createAdapter: (ctx) => new AngelAdapter(ctx),
  authProviders: {
    [AUTH_MODE.MANUAL]: (ctx) => new AngelAuthProvider(ctx),
    [AUTH_MODE.OAUTH]: (ctx) => new (require('./auth/AngelOAuthProvider'))(ctx),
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
    supportedProducts: ['INTRADAY', 'DELIVERY', 'MARGIN', 'CO', 'BO'],
    tokenValidityNote: 'Angel One SmartAPI sessions expire at end of day — reconnect daily.',
  },
};
