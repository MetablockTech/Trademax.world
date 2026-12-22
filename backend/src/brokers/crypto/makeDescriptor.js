/**
 * makeCryptoBroker — build a broker descriptor for a spot exchange served by
 * the shared engine in this folder. A new exchange is:
 *
 *   module.exports = makeCryptoBroker('BYBIT');
 *
 * plus its spec in exchanges.js and one line in brokers/index.js. All
 * behaviour (adapter, auth, signing, mapping, capabilities, rate limits) is
 * shared; only the wire spec differs.
 */
const CryptoAdapter = require('./CryptoAdapter');
const CryptoAuthProvider = require('./CryptoAuthProvider');
const { EXCHANGES, RATE_LIMITS } = require('./exchanges');
const { MARKET, AUTH_MODE, CAPABILITY } = require('../constants');

module.exports = function makeCryptoBroker(exchangeKey) {
  const spec = EXCHANGES[exchangeKey];
  if (!spec) throw new Error(`makeCryptoBroker: no spec for "${exchangeKey}"`);

  const creds = spec.passphrase ? 'API key + secret + passphrase' : 'API key + secret';

  return {
    code: spec.code,
    name: spec.name,
    website: spec.website,
    description: `Trade crypto through your own ${spec.name} spot account (${creds}).`,
    markets: [MARKET.CRYPTO],
    // Force the spec onto every instance so one class can serve them all
    // regardless of what the factory/registry puts in ctx.
    createAdapter: (ctx) => new CryptoAdapter({ ...ctx, spec, broker: spec.code }),
    authProviders: {
      [AUTH_MODE.MANUAL]: (ctx) => new CryptoAuthProvider({ ...ctx, spec, broker: spec.code }),
    },
    capabilities: {
      [CAPABILITY.PLACE_ORDER]: true, [CAPABILITY.MODIFY_ORDER]: false, [CAPABILITY.CANCEL_ORDER]: true,
      [CAPABILITY.POSITIONS]: false, [CAPABILITY.HOLDINGS]: true, [CAPABILITY.FUNDS]: true,
      [CAPABILITY.ORDERS]: true, [CAPABILITY.HISTORY]: false, [CAPABILITY.QUOTES]: true, [CAPABILITY.MARKET_STATUS]: true,
      [CAPABILITY.ORDER_STREAM]: false, [CAPABILITY.TICK_STREAM]: false, [CAPABILITY.OAUTH]: false,
    },
    rateLimits: RATE_LIMITS,
    config: {
      supportedMarkets: ['CRYPTO'],
      via: 'crypto-engine',
      quoteAsset: spec.quote(),
      tokenValidityNote: `${spec.name} API keys are long-lived — revoke them from the exchange's API management page. The key needs SPOT TRADING permission; withdrawal permission is never needed and should stay off.`,
    },
  };
};
