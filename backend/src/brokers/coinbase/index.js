/**
 * Coinbase broker descriptor (crypto). `markets: ['CRYPTO']` tells the router to
 * send crypto orders here — so a user with Coinbase + an Indian/forex broker
 * gets each order routed to the right account automatically.
 */
const CoinbaseAdapter = require('./CoinbaseAdapter');
const CoinbaseAuthProvider = require('./auth/CoinbaseAuthProvider');
const config = require('./config');
const { BROKER, MARKET, AUTH_MODE, CAPABILITY } = require('../constants');

module.exports = {
  code: BROKER.COINBASE,
  name: 'Coinbase',
  website: 'https://www.coinbase.com',
  description: 'Trade crypto through your own Coinbase account (Advanced Trade API key + secret).',
  markets: [MARKET.CRYPTO],
  createAdapter: (ctx) => new CoinbaseAdapter(ctx),
  authProviders: {
    [AUTH_MODE.MANUAL]: (ctx) => new CoinbaseAuthProvider(ctx),
  },
  capabilities: {
    [CAPABILITY.PLACE_ORDER]: true, [CAPABILITY.MODIFY_ORDER]: false, [CAPABILITY.CANCEL_ORDER]: true,
    [CAPABILITY.POSITIONS]: false, [CAPABILITY.HOLDINGS]: true, [CAPABILITY.FUNDS]: true,
    [CAPABILITY.ORDERS]: true, [CAPABILITY.HISTORY]: true, [CAPABILITY.QUOTES]: true, [CAPABILITY.MARKET_STATUS]: true,
    [CAPABILITY.ORDER_STREAM]: false, [CAPABILITY.TICK_STREAM]: false, [CAPABILITY.OAUTH]: false,
  },
  rateLimits: config.RATE_LIMITS,
  config: {
    supportedMarkets: ['CRYPTO'],
    tokenValidityNote: 'Coinbase API keys are long-lived — revoke from Settings → API. The key needs the "Trade" permission.',
  },
};
