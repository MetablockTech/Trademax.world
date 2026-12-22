/**
 * Bybit broker descriptor — spot crypto via the shared `brokers/crypto/` engine.
 * Unified account — set BYBIT_ACCOUNT_TYPE if yours is not UNIFIED.
 *
 * The wire details live in crypto/exchanges.js; this file is only identity.
 */
const makeCryptoBroker = require('../crypto/makeDescriptor');

module.exports = makeCryptoBroker('BYBIT');
