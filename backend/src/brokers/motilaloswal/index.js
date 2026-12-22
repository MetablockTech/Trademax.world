/**
 * Motilal Oswal (OpenAPI) broker descriptor.
 */
const MotilalAdapter = require('./MotilalAdapter');
const MotilalAuthProvider = require('./auth/MotilalAuthProvider');
const config = require('./config');
const { BROKER, MARKET, AUTH_MODE, CAPABILITY } = require('../constants');

module.exports = {
  code: BROKER.MOTILAL_OSWAL,
  name: 'Motilal Oswal',
  website: 'https://motilaloswal.com',
  description: 'Trade NSE, BSE, NFO, BFO, MCX and CDS through your own Motilal Oswal account (OpenAPI).',
  markets: [MARKET.INDIAN],
  createAdapter: (ctx) => new MotilalAdapter(ctx),
  authProviders: { [AUTH_MODE.MANUAL]: (ctx) => new MotilalAuthProvider(ctx) },
  capabilities: {
    [CAPABILITY.PLACE_ORDER]: true, [CAPABILITY.MODIFY_ORDER]: true, [CAPABILITY.CANCEL_ORDER]: true,
    [CAPABILITY.POSITIONS]: true, [CAPABILITY.HOLDINGS]: true, [CAPABILITY.FUNDS]: true,
    [CAPABILITY.ORDERS]: true, [CAPABILITY.HISTORY]: true, [CAPABILITY.QUOTES]: true, [CAPABILITY.MARKET_STATUS]: true,
    [CAPABILITY.ORDER_STREAM]: false, [CAPABILITY.TICK_STREAM]: false, [CAPABILITY.OAUTH]: false,
  },
  rateLimits: config.RATE_LIMITS,
  config: {
    supportedExchanges: ['NSE', 'BSE', 'NFO', 'BFO', 'MCX', 'CDS'],
    supportedProducts: ['INTRADAY', 'DELIVERY', 'MARGIN', 'MTF', 'BO'],
    tokenValidityNote: 'Motilal Oswal auth tokens expire daily — reconnect each morning.',
    quantityNote: 'Orders are sized in lots; the platform converts share quantities using the instrument lot size.',
  },
};
