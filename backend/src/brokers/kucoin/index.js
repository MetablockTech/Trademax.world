/**
 * KuCoin broker descriptor — spot crypto via the shared `brokers/crypto/` engine.
 * Needs the API passphrase you chose at key creation (key version 2).
 *
 * The wire details live in crypto/exchanges.js; this file is only identity.
 */
const makeCryptoBroker = require('../crypto/makeDescriptor');

module.exports = makeCryptoBroker('KUCOIN');
