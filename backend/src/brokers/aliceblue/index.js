/**
 * Alice Blue (ANT API v2) broker descriptor.
 */
const AliceBlueAdapter = require('./AliceBlueAdapter');
const AliceBlueAuthProvider = require('./auth/AliceBlueAuthProvider');
const config = require('./config');
const { BROKER, MARKET, AUTH_MODE, CAPABILITY } = require('../constants');

module.exports = {
  code: BROKER.ALICE_BLUE,
  name: 'Alice Blue',
  website: 'https://aliceblueonline.com',
  description: 'Trade NSE, BSE, NFO, BFO, MCX and CDS through your own Alice Blue account (ANT API).',
  markets: [MARKET.INDIAN],
  createAdapter: (ctx) => new AliceBlueAdapter(ctx),
  authProviders: { [AUTH_MODE.MANUAL]: (ctx) => new AliceBlueAuthProvider(ctx) },
  capabilities: {
    [CAPABILITY.PLACE_ORDER]: true, [CAPABILITY.MODIFY_ORDER]: true, [CAPABILITY.CANCEL_ORDER]: true,
    [CAPABILITY.POSITIONS]: true, [CAPABILITY.HOLDINGS]: true, [CAPABILITY.FUNDS]: true,
    [CAPABILITY.ORDERS]: true, [CAPABILITY.HISTORY]: true, [CAPABILITY.QUOTES]: true, [CAPABILITY.MARKET_STATUS]: true,
    [CAPABILITY.ORDER_STREAM]: false, [CAPABILITY.TICK_STREAM]: false, [CAPABILITY.OAUTH]: false,
  },
  rateLimits: config.RATE_LIMITS,
  config: {
    supportedExchanges: ['NSE', 'BSE', 'NFO', 'BFO', 'MCX', 'CDS'],
    supportedProducts: ['INTRADAY', 'DELIVERY', 'MARGIN', 'MTF', 'CO', 'BO'],
    tokenValidityNote: 'Alice Blue ANT sessions expire daily — reconnect each morning.',
  },
};
