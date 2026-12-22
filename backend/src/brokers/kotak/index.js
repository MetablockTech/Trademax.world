/**
 * Kotak Securities (Neo API) broker descriptor.
 */
const KotakAdapter = require('./KotakAdapter');
const KotakAuthProvider = require('./auth/KotakAuthProvider');
const config = require('./config');
const { BROKER, MARKET, AUTH_MODE, CAPABILITY } = require('../constants');

module.exports = {
  code: BROKER.KOTAK,
  name: 'Kotak Securities',
  website: 'https://kotaksecurities.com',
  description: 'Trade NSE, BSE, NFO, BFO, MCX and CDS through your own Kotak Securities account (Neo API).',
  markets: [MARKET.INDIAN],
  createAdapter: (ctx) => new KotakAdapter(ctx),
  authProviders: { [AUTH_MODE.MANUAL]: (ctx) => new KotakAuthProvider(ctx) },
  capabilities: {
    [CAPABILITY.PLACE_ORDER]: true, [CAPABILITY.MODIFY_ORDER]: true, [CAPABILITY.CANCEL_ORDER]: true,
    [CAPABILITY.POSITIONS]: true, [CAPABILITY.HOLDINGS]: true, [CAPABILITY.FUNDS]: true,
    [CAPABILITY.ORDERS]: true, [CAPABILITY.HISTORY]: true,
    [CAPABILITY.QUOTES]: false,
    [CAPABILITY.MARKET_STATUS]: true,
    [CAPABILITY.ORDER_STREAM]: false, [CAPABILITY.TICK_STREAM]: false, [CAPABILITY.OAUTH]: false,
  },
  rateLimits: config.RATE_LIMITS,
  config: {
    supportedExchanges: ['NSE', 'BSE', 'NFO', 'BFO', 'MCX', 'CDS'],
    supportedProducts: ['INTRADAY', 'DELIVERY', 'MARGIN', 'MTF', 'CO', 'BO'],
    tokenValidityNote: 'Kotak Neo sessions expire daily — generate a fresh login and reconnect each morning.',
  },
};
