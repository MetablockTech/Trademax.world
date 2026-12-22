/**
 * makeNorenBroker — build a broker descriptor for a broker running on the
 * Noren OMS. A new Noren broker is now just:
 *
 *   module.exports = makeNorenBroker({ code: BROKER.ZEBU, name: 'Zebu', website: 'zebuetrade.com' });
 *
 * …plus its base URL in `noren/config.js`. All behaviour — adapter, auth,
 * mappers, symbol resolution, capabilities, rate limits — is shared, exactly
 * like `metaapi/makeDescriptor.js` does for the MT4/MT5 brokers.
 */
const NorenAdapter = require('./NorenAdapter');
const NorenAuthProvider = require('./NorenAuthProvider');
const config = require('./config');
const { MARKET, AUTH_MODE, CAPABILITY } = require('../constants');

module.exports = function makeNorenBroker({ code, name, website, description }) {
  if (!code || !name) throw new Error('makeNorenBroker: code and name are required');
  // Fail at registration, not at first order, if the transport is unconfigured.
  const transport = config.forBroker(code);

  const brokerConfig = {
    supportedExchanges: ['NSE', 'BSE', 'NFO', 'BFO', 'MCX', 'CDS'],
    // Noren has no MTF product; the mapper rejects it with a clear message.
    supportedProducts: ['INTRADAY', 'DELIVERY', 'MARGIN', 'CO', 'BO'],
    supportsQuickAuth: transport.supportsQuickAuth,
    tokenValidityNote: transport.tokenNote,
    brokerName: name,
    via: 'noren',
  };

  return {
    code,
    name,
    website: website || null,
    description: description || `Trade NSE, BSE, NFO, BFO, MCX and CDS through your own ${name} account.`,
    markets: [MARKET.INDIAN],
    // Force the broker code onto every instance so `this.broker` is correct
    // regardless of what the factory puts in ctx.
    createAdapter: (ctx) => new NorenAdapter({ ...ctx, broker: code, config: { ...brokerConfig, ...(ctx.config || {}) } }),
    authProviders: {
      [AUTH_MODE.MANUAL]: (ctx) => new NorenAuthProvider({ ...ctx, broker: code, config: { ...brokerConfig, ...(ctx.config || {}) } }),
    },
    capabilities: {
      [CAPABILITY.PLACE_ORDER]: true, [CAPABILITY.MODIFY_ORDER]: true, [CAPABILITY.CANCEL_ORDER]: true,
      [CAPABILITY.POSITIONS]: true, [CAPABILITY.HOLDINGS]: true, [CAPABILITY.FUNDS]: true,
      [CAPABILITY.ORDERS]: true, [CAPABILITY.HISTORY]: true, [CAPABILITY.QUOTES]: true, [CAPABILITY.MARKET_STATUS]: true,
      [CAPABILITY.ORDER_STREAM]: false, [CAPABILITY.TICK_STREAM]: false, [CAPABILITY.OAUTH]: false,
    },
    rateLimits: config.RATE_LIMITS,
    config: brokerConfig,
  };
};
