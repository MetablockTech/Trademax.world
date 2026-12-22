/**
 * CoinDCX broker descriptor — spot crypto via the shared `brokers/crypto/` engine.
 * Indian exchange — usable from India, unlike Binance.
 *
 * The wire details live in crypto/exchanges.js; this file is only identity.
 */
const makeCryptoBroker = require('../crypto/makeDescriptor');

module.exports = makeCryptoBroker('COINDCX');
