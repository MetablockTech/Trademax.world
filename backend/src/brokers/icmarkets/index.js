/**
 * IC Markets broker descriptor — MT4/MT5 via the shared MetaApi engine.
 * Connect with your IC Markets MetaTrader login + password + server.
 */
const makeMetaApiBroker = require('../metaapi/makeDescriptor');
const { BROKER } = require('../constants');

module.exports = makeMetaApiBroker({
  code: BROKER.IC_MARKETS,
  name: 'IC Markets',
  website: 'https://icmarkets.com',
});
