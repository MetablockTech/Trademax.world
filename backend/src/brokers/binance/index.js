/**
 * Binance broker descriptor (crypto spot). `markets: ['CRYPTO']` tells the
 * router to send crypto orders here — so a user with Binance + an Indian/forex
 * broker gets each order routed to the right account automatically.
 */
const BinanceAdapter = require('./BinanceAdapter');
const BinanceAuthProvider = require('./auth/BinanceAuthProvider');
const config = require('./config');
const { BROKER, MARKET, AUTH_MODE, CAPABILITY } = require('../constants');

module.exports = {
  code: BROKER.BINANCE,
  name: 'Binance',
  website: 'https://www.binance.com',
  description: 'Trade crypto through your own Binance Spot account (API key + secret).',
  markets: [MARKET.CRYPTO],
  createAdapter: (ctx) => new BinanceAdapter(ctx),
  authProviders: {
    [AUTH_MODE.MANUAL]: (ctx) => new BinanceAuthProvider(ctx),
  },
  capabilities: {
    [CAPABILITY.PLACE_ORDER]: true, [CAPABILITY.MODIFY_ORDER]: false, [CAPABILITY.CANCEL_ORDER]: true,
    [CAPABILITY.POSITIONS]: false, [CAPABILITY.HOLDINGS]: true, [CAPABILITY.FUNDS]: true,
    [CAPABILITY.ORDERS]: true, [CAPABILITY.HISTORY]: false, [CAPABILITY.QUOTES]: true, [CAPABILITY.MARKET_STATUS]: true,
    [CAPABILITY.ORDER_STREAM]: false, [CAPABILITY.TICK_STREAM]: false, [CAPABILITY.OAUTH]: false,
  },
  rateLimits: config.RATE_LIMITS,
  config: {
    supportedMarkets: ['CRYPTO'],
    tokenValidityNote: 'Binance API keys are long-lived — revoke from Account → API Management. Enable "Spot Trading" on the key.',
  },
};
