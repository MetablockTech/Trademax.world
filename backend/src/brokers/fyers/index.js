/**
 * FYERS (API v3) broker descriptor.
 */
const FyersAdapter = require('./FyersAdapter');
const FyersAuthProvider = require('./auth/FyersAuthProvider');
const config = require('./config');
const { BROKER, MARKET, AUTH_MODE, CAPABILITY } = require('../constants');

module.exports = {
  code: BROKER.FYERS,
  name: 'FYERS',
  website: 'https://fyers.in',
  description: 'Trade NSE, BSE, NFO, BFO, MCX and CDS through your own FYERS account (API v3).',
  markets: [MARKET.INDIAN],
  createAdapter: (ctx) => new FyersAdapter(ctx),
  authProviders: { [AUTH_MODE.MANUAL]: (ctx) => new FyersAuthProvider(ctx) },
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
    tokenValidityNote: 'FYERS access tokens are valid for the trading day and expire the next morning — reconnect daily.',
  },
};
