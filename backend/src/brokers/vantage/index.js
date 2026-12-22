/**
 * Vantage (Vantage Markets) — MT4/MT5 via the shared MetaApi engine.
 * Connect with your Vantage MetaTrader login + password + server.
 */
const makeMetaApiBroker = require('../metaapi/makeDescriptor');
const { BROKER } = require('../constants');

module.exports = makeMetaApiBroker({
  code: BROKER.VANTAGE,
  name: 'Vantage',
  website: 'https://vantagemarkets.com',
});
