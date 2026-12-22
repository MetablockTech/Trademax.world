/**
 * FXTM (ForexTime) broker descriptor — MT4/MT5 via the shared MetaApi engine.
 * Connect with your FXTM MetaTrader login + password + server.
 */
const makeMetaApiBroker = require('../metaapi/makeDescriptor');
const { BROKER } = require('../constants');

module.exports = makeMetaApiBroker({
  code: BROKER.FXTM,
  name: 'FXTM',
  website: 'https://forextime.com',
});
