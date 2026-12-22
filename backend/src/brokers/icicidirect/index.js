/**
 * ICICI Direct (Breeze API) broker descriptor.
 */
const BreezeAdapter = require('./BreezeAdapter');
const BreezeAuthProvider = require('./auth/BreezeAuthProvider');
const config = require('./config');
const { BROKER, MARKET, AUTH_MODE, CAPABILITY } = require('../constants');

module.exports = {
  code: BROKER.ICICI_DIRECT,
  name: 'ICICI Direct',
  website: 'https://icicidirect.com',
  description: 'Trade NSE, BSE and F&O through your own ICICI Direct account (Breeze API).',
  markets: [MARKET.INDIAN],
  createAdapter: (ctx) => new BreezeAdapter(ctx),
  authProviders: { [AUTH_MODE.MANUAL]: (ctx) => new BreezeAuthProvider(ctx) },
  capabilities: {
    [CAPABILITY.PLACE_ORDER]: true, [CAPABILITY.MODIFY_ORDER]: true, [CAPABILITY.CANCEL_ORDER]: true,
    [CAPABILITY.POSITIONS]: true, [CAPABILITY.HOLDINGS]: true, [CAPABILITY.FUNDS]: true,
    [CAPABILITY.ORDERS]: true, [CAPABILITY.HISTORY]: true, [CAPABILITY.QUOTES]: true, [CAPABILITY.MARKET_STATUS]: true,
    [CAPABILITY.ORDER_STREAM]: false, [CAPABILITY.TICK_STREAM]: false, [CAPABILITY.OAUTH]: false,
  },
  rateLimits: config.RATE_LIMITS,
  config: {
    supportedExchanges: ['NSE', 'BSE', 'NFO', 'BFO'],
    supportedProducts: ['INTRADAY', 'DELIVERY', 'MARGIN', 'MTF'],
    tokenValidityNote: 'Breeze session tokens expire daily — generate a fresh one from the Breeze login and reconnect.',
    productNote: 'Breeze names the product after the SEGMENT (cash / margin / futures / options); the adapter derives it from the instrument.',
  },
};
