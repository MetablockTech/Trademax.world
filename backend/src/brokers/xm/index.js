/**
 * XM broker descriptor — MT4/MT5 via the shared MetaApi engine.
 * Connect with your XM MetaTrader login + password + server.
 */
const makeMetaApiBroker = require('../metaapi/makeDescriptor');
const { BROKER } = require('../constants');

module.exports = makeMetaApiBroker({
  code: BROKER.XM,
  name: 'XM',
  website: 'https://xm.com',
});
