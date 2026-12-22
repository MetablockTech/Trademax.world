/**
 * MEXC broker descriptor — spot crypto via the shared `brokers/crypto/` engine.
 * REST is Binance-compatible, so it reuses that wire shape.
 *
 * The wire details live in crypto/exchanges.js; this file is only identity.
 */
const makeCryptoBroker = require('../crypto/makeDescriptor');

module.exports = makeCryptoBroker('MEXC');
