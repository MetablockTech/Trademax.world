/**
 * Flattrade broker descriptor — PiConnect, which is Noren under the hood, so it
 * rides the shared `brokers/noren/` engine.
 *
 * Flattrade mints session tokens through its own api-key/request-code exchange
 * at authapi.flattrade.in rather than Noren QuickAuth, so `supportsQuickAuth`
 * is false in noren/config.js and only token-paste is offered.
 */
const makeNorenBroker = require('../noren/makeDescriptor');
const { BROKER } = require('../constants');

module.exports = makeNorenBroker({
  code: BROKER.FLATTRADE,
  name: 'Flattrade',
  website: 'https://flattrade.in',
});
