/**
 * Shoonya (Finvasia) broker descriptor — Noren OMS via the shared
 * `brokers/noren/` engine. Finvasia authored Noren, so this is the reference
 * implementation of the platform.
 */
const makeNorenBroker = require('../noren/makeDescriptor');
const { BROKER } = require('../constants');

module.exports = makeNorenBroker({
  code: BROKER.SHOONYA,
  name: 'Shoonya',
  website: 'https://shoonya.com',
});
