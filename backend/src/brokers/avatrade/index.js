/**
 * AvaTrade broker descriptor — MT4/MT5 via the shared MetaApi engine.
 * Connect with your AvaTrade MetaTrader login + password + server.
 */
const makeMetaApiBroker = require('../metaapi/makeDescriptor');
const { BROKER } = require('../constants');

module.exports = makeMetaApiBroker({
  code: BROKER.AVATRADE,
  name: 'AvaTrade',
  website: 'https://avatrade.com',
});
