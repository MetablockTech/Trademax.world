/**
 * Exness broker descriptor (forex / metals / crypto / indices CFDs).
 *
 * Reached through MetaApi (MT4/MT5) — same shared `brokers/metaapi/` engine as
 * Pepperstone. Exness "standard" symbols are plain (EURUSD) but some account
 * types suffix them (e.g. 'm'/'z'); set EXNESS_SYMBOL_SUFFIX if yours do.
 */
const makeMetaApiBroker = require('../metaapi/makeDescriptor');
const { BROKER } = require('../constants');

module.exports = makeMetaApiBroker({
  code: BROKER.EXNESS,
  name: 'Exness',
  website: 'https://exness.com',
});
