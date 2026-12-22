/**
 * 5paisa (OpenAPI) broker descriptor.
 */
const FivePaisaAdapter = require('./FivePaisaAdapter');
const FivePaisaAuthProvider = require('./auth/FivePaisaAuthProvider');
const config = require('./config');
const { BROKER, MARKET, AUTH_MODE, CAPABILITY } = require('../constants');

module.exports = {
  code: BROKER.FIVEPAISA,
  name: '5paisa',
  website: 'https://5paisa.com',
  description: 'Trade NSE, BSE, NFO, BFO, MCX and CDS through your own 5paisa account (OpenAPI).',
  markets: [MARKET.INDIAN],
  createAdapter: (ctx) => new FivePaisaAdapter(ctx),
  authProviders: { [AUTH_MODE.MANUAL]: (ctx) => new FivePaisaAuthProvider(ctx) },
  capabilities: {
    [CAPABILITY.PLACE_ORDER]: true, [CAPABILITY.MODIFY_ORDER]: true, [CAPABILITY.CANCEL_ORDER]: true,
    [CAPABILITY.POSITIONS]: true, [CAPABILITY.HOLDINGS]: true, [CAPABILITY.FUNDS]: true,
    [CAPABILITY.ORDERS]: true, [CAPABILITY.HISTORY]: true, [CAPABILITY.QUOTES]: true, [CAPABILITY.MARKET_STATUS]: true,
    [CAPABILITY.ORDER_STREAM]: false, [CAPABILITY.TICK_STREAM]: false, [CAPABILITY.OAUTH]: false,
  },
  rateLimits: config.RATE_LIMITS,
  config: {
    supportedExchanges: ['NSE', 'BSE', 'NFO', 'BFO', 'MCX', 'CDS'],
    // 5paisa has no product enum: its API only distinguishes intraday from
    // delivery, so CO / BO / MTF cannot be expressed at all.
    supportedProducts: ['INTRADAY', 'DELIVERY', 'MARGIN'],
    tokenValidityNote: '5paisa access tokens expire daily — reconnect each morning.',
  },
};
