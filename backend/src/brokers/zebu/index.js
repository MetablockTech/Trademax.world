/**
 * Zebu (Mynt) broker descriptor — Noren OMS via the shared `brokers/noren/`
 * engine.
 */
const makeNorenBroker = require('../noren/makeDescriptor');
const { BROKER } = require('../constants');

module.exports = makeNorenBroker({
  code: BROKER.ZEBU,
  name: 'Zebu',
  website: 'https://zebuetrade.com',
});
