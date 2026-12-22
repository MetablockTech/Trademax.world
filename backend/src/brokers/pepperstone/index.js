/**
 * Pepperstone broker descriptor (forex / indices / commodities / CFDs).
 *
 * Reached through MetaApi because Pepperstone has no first-party REST API. All
 * behaviour lives in the shared `brokers/metaapi/` engine — this file only
 * declares Pepperstone's identity. If Pepperstone symbols carry a suffix on your
 * account type, set PEPPERSTONE_SYMBOL_SUFFIX (e.g. '.a').
 */
const makeMetaApiBroker = require('../metaapi/makeDescriptor');
const { BROKER } = require('../constants');

module.exports = makeMetaApiBroker({
  code: BROKER.PEPPERSTONE,
  name: 'Pepperstone',
  website: 'https://pepperstone.com',
});
