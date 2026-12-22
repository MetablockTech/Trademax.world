/**
 * Zerodha (Kite Connect) broker descriptor.
 */
const ZerodhaAdapter = require('./ZerodhaAdapter');
const KiteAuthProvider = require('./auth/KiteAuthProvider');
const config = require('./config');
const { BROKER, AUTH_MODE, CAPABILITY } = require('../constants');

module.exports = {
  code: BROKER.ZERODHA,
  name: 'Zerodha',
  website: 'https://kite.trade',
  description: 'Trade NSE, BSE, NFO, BFO, MCX and CDS through your own Zerodha account (Kite Connect).',
  createAdapter: (ctx) => new ZerodhaAdapter(ctx),
  authProviders: {
    [AUTH_MODE.MANUAL]: (ctx) => new KiteAuthProvider(ctx),
    [AUTH_MODE.OAUTH]: (ctx) => new (require('./auth/ZerodhaOAuthProvider'))(ctx),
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
    supportedProducts: ['INTRADAY', 'DELIVERY', 'MARGIN', 'MTF', 'CO', 'BO'],
    tokenValidityNote: 'Kite access tokens expire the next morning — reconnect daily (or via the request-token exchange).',
  },
};
