/**
 * A broker's own switches, enforced on the server — hiding a button in the
 * client is not a control.
 *
 *   requireFeature(key)     403 FEATURE_DISABLED when the broker this request
 *                           belongs to has turned `key` off (Tenant.features;
 *                           unset = on). The platform itself is never gated.
 *   requireOrderMarket      403 MARKET_DISABLED for an order on an instrument
 *                           whose market the broker does not trade
 *                           (Tenant.enabledMarkets). A validation in front of
 *                           order placement — nothing in execution changes.
 *
 * Both read the request's tenant context (resolveTenant / authenticate).
 */
const Instrument = require('../models/Instrument');
const tenantService = require('../services/tenantService');
const { AppError } = require('../utils/errors');

/**
 * Money switches (Phase 4), checked inside the handlers that know the rail:
 *   wallet  off → no deposits, withdrawals or transfers to other users here;
 *                 balances, history and moves between one's own wallets stay
 *   usdt    off → the crypto (USDT) rail is refused both ways
 *   kyc     off → this broker does not run KYC on the platform: no KYC
 *                 submission, and the KYC gates do not apply to its users
 */
const FEATURE_MESSAGES = {
  wallet: 'Deposits and withdrawals are not available on this site.',
  usdt: 'USDT (crypto) payments are not available on this site.',
  kyc: 'KYC is not collected on this site.',
  algo: 'Algo trading is not available on this site.',
};

/** 403 FEATURE_DISABLED unless `key` is on for this request's broker. */
async function assertFeature(key) {
  if (await tenantService.featureOnHere(key)) return;
  throw new AppError(FEATURE_MESSAGES[key] || 'This feature is not available on this site.', 403, 'FEATURE_DISABLED');
}

/** The USDT (crypto) rail: method / type CRYPTO, a USDT payment method, or USDT itself. */
const isCryptoRail = ({ method, type, currency } = {}) =>
  /CRYPTO|USDT/i.test(String(method || '')) || String(type || '').toUpperCase() === 'CRYPTO'
  || String(currency || '').toUpperCase() === 'USDT';

/** Must this user's KYC be approved before money moves? The env, and the broker's own switch. */
const kycRequiredHere = async () =>
  (process.env.KYC_REQUIRED || 'true').toLowerCase() !== 'false' && tenantService.featureOnHere('kyc');

const requireFeature = (key) => async (req, res, next) => {
  try {
    if (await tenantService.featureOnHere(key)) return next();
    return next(new AppError(FEATURE_MESSAGES[key] || 'This feature is not available on this site.', 403, 'FEATURE_DISABLED'));
  } catch (err) {
    return next(err);
  }
};

const categoryCache = new Map(); // symbol → { category, at }
const CATEGORY_TTL_MS = 5 * 60 * 1000;

async function categoryOf(symbol) {
  const hit = categoryCache.get(symbol);
  if (hit && Date.now() - hit.at < CATEGORY_TTL_MS) return hit.category;
  const inst = await Instrument.findOne({ symbol }).select('category').lean();
  const category = inst ? inst.category : null;
  categoryCache.set(symbol, { category, at: Date.now() });
  return category;
}

async function requireOrderMarket(req, res, next) {
  try {
    const markets = await tenantService.enabledMarketsHere();
    if (!markets) return next();
    const symbol = String((req.body && req.body.symbol) || '').trim().toUpperCase();
    if (!symbol) return next(); // the controller rejects a missing symbol itself
    const category = await categoryOf(symbol);
    if (category && !markets.includes(category)) {
      return next(new AppError(`${category} trading is not available on this site.`, 403, 'MARKET_DISABLED'));
    }
    return next();
  } catch (err) {
    return next(err);
  }
}

module.exports = { requireFeature, requireOrderMarket, assertFeature, isCryptoRail, kycRequiredHere };
