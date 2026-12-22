/**
 * makeMetaApiBroker — build a broker descriptor for an MT4/MT5 broker reached
 * through MetaApi. A new MT broker is now just:
 *
 *   module.exports = makeMetaApiBroker({ code: BROKER.EXNESS, name: 'Exness', website: 'https://exness.com' });
 *
 * All behaviour (adapter, auth, mappers, capabilities, rate limits) is shared;
 * only the identity fields differ. Per-broker symbol suffix / lot scaling are
 * env-driven (`<CODE>_SYMBOL_SUFFIX`, `<CODE>_LOTS_PER_QTY`) — see metaapi/config.js.
 */
const MetaApiAdapter = require('./MetaApiAdapter');
const MetaApiAuthProvider = require('./MetaApiAuthProvider');
const config = require('./config');
const { MARKET, AUTH_MODE, CAPABILITY } = require('../constants');

module.exports = function makeMetaApiBroker({ code, name, website, description }) {
  if (!code || !name) throw new Error('makeMetaApiBroker: code and name are required');
  return {
    code,
    name,
    website: website || null,
    description: description || `Trade forex, indices, commodities & CFDs through your own ${name} MT4/MT5 account (via MetaApi).`,
    markets: [MARKET.FOREX],
    // Force the broker code onto every instance so this.broker is always correct
    // regardless of what the factory/registry puts in ctx.
    createAdapter: (ctx) => new MetaApiAdapter({ ...ctx, broker: code }),
    authProviders: { [AUTH_MODE.MANUAL]: (ctx) => new MetaApiAuthProvider({ ...ctx, broker: code }) },
    capabilities: {
      [CAPABILITY.PLACE_ORDER]: true, [CAPABILITY.MODIFY_ORDER]: true, [CAPABILITY.CANCEL_ORDER]: true,
      // An MT position has its own id and the account hedges, so it must be
      // closed by id — the opposite order would open a second position.
      [CAPABILITY.CLOSE_POSITION]: true,
      // MetaApiAdapter.placeOrder passes stopLoss/takeProfit straight into
      // create{Market,Limit}{Buy,Sell}Order, so MT validates them as part of the
      // trade request: a stop it won't take rejects the ORDER instead of leaving
      // a live position with nothing behind it. Every broker built from this
      // factory shares that one adapter, so the flag is true for all of them.
      [CAPABILITY.PROTECTIVE_STOPS]: true,
      [CAPABILITY.POSITIONS]: true, [CAPABILITY.HOLDINGS]: false, [CAPABILITY.FUNDS]: true,
      [CAPABILITY.ORDERS]: true, [CAPABILITY.HISTORY]: true, [CAPABILITY.QUOTES]: true, [CAPABILITY.MARKET_STATUS]: true,
      // See config.streaming(): opt-in, because a live terminal connection
      // bills and holds memory per connected user.
      [CAPABILITY.ORDER_STREAM]: config.streaming(), [CAPABILITY.TICK_STREAM]: false, [CAPABILITY.OAUTH]: false,
    },
    rateLimits: config.RATE_LIMITS,
    config: {
      supportedMarkets: ['FOREX'],
      via: 'metaapi',
      note: 'Needs METAAPI_TOKEN (server secret) + `npm i metaapi.cloud-sdk`. One MetaApi account hosts all users; the MT password is sent to MetaApi at connect and never stored on this platform.',
    },
  };
};
