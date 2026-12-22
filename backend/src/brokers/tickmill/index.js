/**
 * Tickmill broker descriptor — MT4/MT5 via the shared MetaApi engine.
 * Connect with your Tickmill MetaTrader login + password + server.
 */
const makeMetaApiBroker = require('../metaapi/makeDescriptor');
const { BROKER } = require('../constants');

module.exports = makeMetaApiBroker({
  code: BROKER.TICKMILL,
  name: 'Tickmill',
  website: 'https://tickmill.com',
});
