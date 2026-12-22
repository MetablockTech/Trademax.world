/**
 * Generic MetaTrader broker descriptor — connect ANY MT4/MT5 broker.
 *
 * The catch-all for forex brokers not listed individually. The user just types
 * their MetaTrader login + password + server (no suggestions — the server can be
 * from any broker). Same shared `brokers/metaapi/` engine as Exness/Pepperstone.
 */
const makeMetaApiBroker = require('../metaapi/makeDescriptor');
const { BROKER } = require('../constants');

module.exports = makeMetaApiBroker({
  code: BROKER.METATRADER,
  name: 'MetaTrader (MT4/MT5)',
  website: 'https://metaquotes.net',
  description: 'Connect ANY MT4/MT5 broker with your account login, password and server name.',
});
