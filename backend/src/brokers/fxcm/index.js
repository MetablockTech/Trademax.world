/**
 * FXCM broker descriptor — reached through MetaApi (MT4/MT5).
 *
 * FXCM has no usable first-party REST API (deprecated post-StoneX), but it
 * offers MT4/MT5 — so via the shared `brokers/metaapi/` engine it connects with
 * a simple login + password + server, exactly like Exness/Pepperstone.
 */
const makeMetaApiBroker = require('../metaapi/makeDescriptor');
const { BROKER } = require('../constants');

module.exports = makeMetaApiBroker({
  code: BROKER.FXCM,
  name: 'FXCM',
  website: 'https://fxcm.com',
});
