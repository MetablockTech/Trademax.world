/**
 * HFM (HF Markets, formerly HotForex) — MT4/MT5 via the shared MetaApi engine.
 * Connect with your HFM MetaTrader login + password + server.
 */
const makeMetaApiBroker = require('../metaapi/makeDescriptor');
const { BROKER } = require('../constants');

module.exports = makeMetaApiBroker({
  code: BROKER.HFM,
  name: 'HFM',
  website: 'https://hfm.com',
});
