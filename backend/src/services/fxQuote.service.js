/**
 * fxQuote.service.js — the single place a deposit or withdrawal is priced.
 *
 * Every funding movement answers the same four questions, in this order:
 *
 *   1. can this rail settle this currency?
 *   2. what rate applies — and is it a deposit rate or a withdrawal rate?
 *   3. what does the platform charge?
 *   4. what does the account actually receive / what does the user actually get?
 *
 * Both the preview endpoint and the confirm endpoint call `quote()`, so what
 * the user was shown and what is committed come from one code path. A preview
 * computed one way and a commit computed another is how a user is charged
 * something they never agreed to.
 *
 * The returned `rate` and `rateSource` are meant to be SNAPSHOTTED onto the
 * transaction. This table is configuration and can be edited at any time; a
 * historical deposit must never re-price itself because an admin changed a
 * number afterwards.
 *
 * Rounding: money is rounded to 2dp only at the very end, on the amounts. The
 * rate is never rounded — rounding a rate and then multiplying compounds the
 * error into the amount.
 */
const ExchangeRate = require('../models/ExchangeRate');
const PaymentMethod = require('../models/PaymentMethod');
const currencyService = require('./currencyService');
const { AppError } = require('../utils/errors');

const BASE = 'USD';
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/**
 * Units of `quote` per 1 USD, for the given direction.
 *
 * MANUAL never falls back to the live rate. An admin who pinned ₹90 gets ₹90;
 * quietly serving a live rate instead would silently undo the decision at the
 * exact moment it matters. A manual row with no rate configured for this
 * direction is an error, not an invitation to guess.
 *
 * @param {string} quote  currency code, e.g. 'INR'
 * @param {'DEPOSIT'|'WITHDRAWAL'} direction
 * @returns {Promise<{rate: number, source: string, mode: string}>}
 */
async function getRate(quote, direction) {
  const code = String(quote || '').toUpperCase();
  if (!code) throw new AppError('Currency is required', 400, 'CURRENCY_REQUIRED');
  if (code === BASE) return { rate: 1, source: 'BASE', mode: 'AUTO' };

  const row = await ExchangeRate.findOne({ quoteCurrency: code });
  if (!row) {
    throw new AppError(`No exchange rate configured for ${code}.`, 400, 'RATE_NOT_CONFIGURED');
  }
  if (!row.enabled) {
    throw new AppError(`${code} is not currently available.`, 400, 'CURRENCY_DISABLED');
  }

  if (row.mode === 'MANUAL') {
    const rate = direction === 'WITHDRAWAL' ? row.withdrawalRate : row.depositRate;
    if (!(Number(rate) > 0)) {
      throw new AppError(
        `No manual ${direction.toLowerCase()} rate configured for ${code}.`,
        400,
        'RATE_NOT_CONFIGURED'
      );
    }
    return { rate: Number(rate), source: `MANUAL:${direction}`, mode: 'MANUAL' };
  }

  // AUTO — live provider. Only USD/INR has a live feed today; anything else in
  // AUTO mode has no source, and inventing one would be worse than refusing.
  if (code === 'INR') {
    const live = await currencyService.getUsdInrRate();
    if (!(Number(live) > 0)) throw new AppError('Live rate unavailable for INR.', 503, 'RATE_UNAVAILABLE');
    return { rate: Number(live), source: 'AUTO:LIVE', mode: 'AUTO' };
  }
  throw new AppError(
    `${code} has no live rate source. Set it to MANUAL and configure a rate.`,
    400,
    'RATE_NOT_CONFIGURED'
  );
}

/** Percent + fixed, in USD. Fixed is already USD; percent applies to the USD gross. */
function _fee(feeCfg, usdGross) {
  const percent = Number(feeCfg?.percent) || 0;
  const fixed = Number(feeCfg?.fixed) || 0;
  return round2((usdGross * percent) / 100 + fixed);
}

/**
 * Price a funding movement.
 *
 * @param {object} p
 * @param {string} p.methodCode      PaymentMethod.code
 * @param {string} p.currency        what the user types the amount in
 * @param {number} p.amount          gross, in `currency`
 * @param {'DEPOSIT'|'WITHDRAWAL'} p.direction
 */
async function quote({ methodCode, currency, amount, direction }) {
  if (!['DEPOSIT', 'WITHDRAWAL'].includes(direction)) {
    throw new AppError('direction must be DEPOSIT or WITHDRAWAL', 400, 'INVALID_DIRECTION');
  }
  const gross = Number(amount);
  if (!Number.isFinite(gross) || gross <= 0) {
    throw new AppError('Enter an amount greater than 0', 400, 'INVALID_AMOUNT');
  }

  const method = await PaymentMethod.findOne({ code: String(methodCode || '').toUpperCase() });
  if (!method) throw new AppError('Unknown payment method', 400, 'PAYMENT_METHOD_NOT_FOUND');
  if (!method.enabled) throw new AppError(`${method.name} is not available`, 400, 'PAYMENT_METHOD_DISABLED');
  if (direction === 'DEPOSIT' && !method.supportsDeposit) {
    throw new AppError(`${method.name} cannot be used for deposits`, 400, 'DIRECTION_NOT_SUPPORTED');
  }
  if (direction === 'WITHDRAWAL' && !method.supportsWithdrawal) {
    throw new AppError(`${method.name} cannot be used for withdrawals`, 400, 'DIRECTION_NOT_SUPPORTED');
  }
  // Empty supportedCurrencies means unconfigured, and is refused rather than
  // read as "any" — see the model comment.
  if (!method.supports(currency)) {
    throw new AppError(
      `${method.name} does not support ${String(currency).toUpperCase()}`,
      400,
      'CURRENCY_NOT_SUPPORTED'
    );
  }
  if (method.minAmount != null && gross < method.minAmount) {
    throw new AppError(`Minimum is ${method.minAmount} ${String(currency).toUpperCase()}`, 400, 'BELOW_MINIMUM');
  }
  if (method.maxAmount != null && gross > method.maxAmount) {
    throw new AppError(`Maximum is ${method.maxAmount} ${String(currency).toUpperCase()}`, 400, 'ABOVE_MAXIMUM');
  }

  const { rate, source, mode } = await getRate(currency, direction);

  // Convert first, then charge. Fees are configured in USD terms, so applying
  // them before conversion would make the same configured fee mean different
  // things depending on the currency the user happened to pick.
  const usdGross = round2(gross / rate);
  const feeCfg = direction === 'DEPOSIT' ? method.depositFee : method.withdrawalFee;
  const feeUsd = _fee(feeCfg, usdGross);

  if (feeUsd >= usdGross) {
    throw new AppError('Amount is too small — the fee would consume it entirely', 400, 'AMOUNT_BELOW_FEE');
  }
  const usdNet = round2(usdGross - feeUsd);

  return {
    direction,
    method: { code: method.code, name: method.name },
    // What the user typed.
    currency: String(currency).toUpperCase(),
    grossAmount: round2(gross),
    // The rate actually applied — snapshot this onto the transaction.
    rate,
    rateSource: source,
    rateMode: mode,
    accountCurrency: BASE,
    // USD before fees.
    convertedAmount: usdGross,
    fee: feeUsd,
    feeCurrency: BASE,
    // DEPOSIT: what the account is credited. WITHDRAWAL: what the account is
    // debited is the GROSS (usdGross); usdNet is what the user is paid out.
    netAmount: usdNet,
    // Ready-to-render summary so the UI cannot invent its own arithmetic.
    summary: direction === 'DEPOSIT'
      ? { label: 'You will receive', value: usdNet, currency: BASE }
      : { label: 'You receive', value: round2(usdNet * rate), currency: String(currency).toUpperCase() },
  };
}

/** Currencies a given rail can settle, filtered to ones that are enabled. */
async function currenciesFor(methodCode) {
  const method = await PaymentMethod.findOne({ code: String(methodCode || '').toUpperCase() });
  if (!method) throw new AppError('Unknown payment method', 400, 'PAYMENT_METHOD_NOT_FOUND');
  const rows = await ExchangeRate.find({ enabled: true }).lean();
  const enabled = new Set([BASE, ...rows.map((r) => r.quoteCurrency)]);
  return method.supportedCurrencies
    .map((c) => String(c).toUpperCase())
    .filter((c) => enabled.has(c));
}

module.exports = { quote, getRate, currenciesFor, BASE };
