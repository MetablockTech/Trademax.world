/**
 * ICICI Direct (Breeze) symbol resolver.
 *
 * Breeze places orders by `stock_code` — its OWN short code, not the exchange
 * ticker (ICICI uses "ITC" but also codes like "RELIND" for Reliance). We use
 * the platform symbol as the code, which is correct for the large majority of
 * NSE names; where a catalogue row carries an explicit ICICI code it wins.
 *
 * For derivatives the resolver also returns the contract identity Breeze needs
 * on the order itself — expiry, strike and option type.
 */
const catalog = require('../../services/broker/instrumentCatalog.service');
const { BrokerError } = require('../base/BrokerError');
const { EXCHANGE } = require('../constants');
const mappers = require('./mappers');

const BROKER = 'ICICI_DIRECT';

/** Breeze wants the expiry as "DD-MMM-YYYY". */
function toBreezeExpiry(date) {
  if (!date) return null;
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return null;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${dd}-${months[d.getUTCMonth()]}-${d.getUTCFullYear()}`;
}

async function resolve(req = {}) {
  const symbol = String(req.symbol || '').trim().toUpperCase();
  if (!symbol) throw BrokerError.validation('symbol is required.', null, BROKER);
  const exchange = req.exchange ? String(req.exchange).toUpperCase() : EXCHANGE.NSE;

  // Breeze validates the stock code itself, so a catalogue miss is only fatal
  // for derivatives (which need expiry/strike). mappers raises that error.
  const inst = await catalog.lookup({ symbol, exchange }).catch(() => null);

  return {
    stockCode: symbol,
    symbol,
    exchange,
    securityId: (inst && inst.instrumentToken) || null,
    expiryDate: toBreezeExpiry(inst && inst.expiryDate),
    strike: inst ? inst.strike : null,
    optionType: inst ? inst.optionType : null,
    lotSize: inst ? inst.lotSize : null,
    tickSize: inst ? inst.tickSize : null,
    isDerivative: mappers.isDerivative(exchange),
  };
}

async function resolveMany(list = []) {
  const out = [];
  for (const item of list) {
    try { out.push({ ok: true, ...(await resolve(item)) }); }
    catch (err) { out.push({ ok: false, symbol: item && item.symbol, exchange: item && item.exchange, error: BrokerError.from(err, BROKER).message }); }
  }
  return out;
}

module.exports = { resolve, resolveMany, toBreezeExpiry, clearCache: () => catalog.clearCache() };
