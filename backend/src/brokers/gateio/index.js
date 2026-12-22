/**
 * Gate.io broker descriptor — spot crypto via the shared `brokers/crypto/` engine.
 * Gate requires client order ids to start with "t-"; the engine adds it.
 *
 * The wire details live in crypto/exchanges.js; this file is only identity.
 */
const makeCryptoBroker = require('../crypto/makeDescriptor');

module.exports = makeCryptoBroker('GATEIO');
