/**
 * Crypto.com broker descriptor — spot crypto via the shared `brokers/crypto/` engine.
 * RPC-style API — quote asset is USD, not USDT.
 *
 * The wire details live in crypto/exchanges.js; this file is only identity.
 */
const makeCryptoBroker = require('../crypto/makeDescriptor');

module.exports = makeCryptoBroker('CRYPTOCOM');
