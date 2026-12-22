/**
 * Kraken broker descriptor — spot crypto via the shared `brokers/crypto/` engine.
 * Kraken spells BTC as XBT; the engine translates both ways.
 *
 * The wire details live in crypto/exchanges.js; this file is only identity.
 */
const makeCryptoBroker = require('../crypto/makeDescriptor');

module.exports = makeCryptoBroker('KRAKEN');
