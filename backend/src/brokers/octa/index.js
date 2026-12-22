/**
 * Octa (formerly OctaFX) — MT4/MT5 via the shared MetaApi engine.
 * Connect with your Octa MetaTrader login + password + server.
 */
const makeMetaApiBroker = require('../metaapi/makeDescriptor');
const { BROKER } = require('../constants');

module.exports = makeMetaApiBroker({
  code: BROKER.OCTA,
  name: 'Octa',
  website: 'https://octa.com',
});
