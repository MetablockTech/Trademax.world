/**
 * fxController.js — currency configuration (admin) and funding quotes (user).
 *
 * Everything monetary here goes through services/fxQuote.service, so a rate or
 * fee can only be resolved one way no matter who asks. The admin half writes
 * configuration; the user half reads a price. They never duplicate each other's
 * arithmetic.
 */
const { sendSuccess, asyncHandler, AppError } = require('../utils/errors');
const ExchangeRate = require('../models/ExchangeRate');
const PaymentMethod = require('../models/PaymentMethod');
const User = require('../models/User');
const fx = require('../services/fxQuote.service');
const { AuditLog } = require('../models/index');

// ─── User-facing ─────────────────────────────────────────────────────

/**
 * GET /fx/currencies — currencies enabled for DISPLAY.
 * Base is always present; it is the account currency and cannot be disabled.
 */
const listDisplayCurrencies = asyncHandler(async (req, res) => {
  const rows = await ExchangeRate.find({ enabled: true }).select('quoteCurrency symbol').lean();
  sendSuccess(res, [
    { code: fx.BASE, symbol: '$' },
    ...rows.map((r) => ({ code: r.quoteCurrency, symbol: r.symbol || '' })),
  ]);
});

/** PUT /fx/display-currency — { currency } */
const setDisplayCurrency = asyncHandler(async (req, res) => {
  const code = String(req.body?.currency || '').toUpperCase();
  if (!code) throw new AppError('currency is required', 400, 'CURRENCY_REQUIRED');
  if (code !== fx.BASE) {
    const row = await ExchangeRate.findOne({ quoteCurrency: code, enabled: true }).lean();
    if (!row) throw new AppError(`${code} is not available`, 400, 'CURRENCY_DISABLED');
  }
  await User.updateOne({ _id: req.userId }, { $set: { preferredDisplayCurrency: code } });
  sendSuccess(res, { preferredDisplayCurrency: code });
});

/** GET /fx/payment-methods?direction=DEPOSIT|WITHDRAWAL */
const listPaymentMethods = asyncHandler(async (req, res) => {
  const direction = String(req.query.direction || 'DEPOSIT').toUpperCase();
  const filter = { enabled: true };
  if (direction === 'WITHDRAWAL') filter.supportsWithdrawal = true;
  else filter.supportsDeposit = true;

  let methods = await PaymentMethod.find(filter).sort({ sortOrder: 1, name: 1 }).lean();
  // A broker with USDT off offers no crypto rail (the deposit refuses it too).
  const { isCryptoRail } = require('../middleware/tenantFeature');
  if (!(await require('../services/tenantService').featureOnHere('usdt'))) {
    methods = methods.filter((m) => !isCryptoRail({ method: m.code })
      && !(m.supportedCurrencies || []).includes('USDT'));
  }
  // Only offer currencies that are BOTH supported by the rail and enabled
  // platform-wide — a rail listing a currency whose rate was switched off
  // would otherwise dead-end at the quote step.
  const enabled = new Set([
    fx.BASE,
    ...(await ExchangeRate.find({ enabled: true }).select('quoteCurrency').lean()).map((r) => r.quoteCurrency),
  ]);
  sendSuccess(res, methods.map((m) => ({
    code: m.code,
    name: m.name,
    instructions: m.instructions,
    minAmount: m.minAmount,
    maxAmount: m.maxAmount,
    currencies: (m.supportedCurrencies || []).map((c) => String(c).toUpperCase()).filter((c) => enabled.has(c)),
  })));
});

/**
 * POST /fx/quote — { methodCode, currency, amount, direction }
 *
 * The preview the user confirms against. The commit path calls the same
 * quote() with the same inputs, so the number shown is the number booked.
 */
const quote = asyncHandler(async (req, res) => {
  const { methodCode, currency, amount, direction } = req.body || {};
  sendSuccess(res, await fx.quote({
    methodCode, currency, amount, direction: String(direction || 'DEPOSIT').toUpperCase(),
  }));
});

// ─── Admin ───────────────────────────────────────────────────────────

const _audit = async (req, action, targetId, metadata) => {
  try {
    await AuditLog.create({
      actorId: req.userId, actorRole: req.user?.role || 'ADMIN',
      action, targetType: 'FX', targetId: String(targetId), metadata, ip: req.ip,
    });
  } catch (e) { console.error('[fx] audit write failed:', e.message); }
};

/** GET /admin/fx/rates */
const adminListRates = asyncHandler(async (req, res) => {
  sendSuccess(res, await ExchangeRate.find({}).sort({ quoteCurrency: 1 }).lean());
});

/**
 * PUT /admin/fx/rates/:currency
 * Body: { mode, depositRate, withdrawalRate, enabled, symbol }
 *
 * Validated hard because a bad rate here silently mis-prices every future
 * deposit: a negative or zero rate would invert or divide-by-zero the
 * conversion, and MANUAL mode without a rate has nothing to fall back to.
 */
const adminUpsertRate = asyncHandler(async (req, res) => {
  const code = String(req.params.currency || '').toUpperCase();
  if (!/^[A-Z]{3,10}$/.test(code)) throw new AppError('Invalid currency code', 400, 'INVALID_CURRENCY');
  if (code === fx.BASE) throw new AppError(`${fx.BASE} is the base currency and has no rate`, 400, 'BASE_CURRENCY');

  const { mode, depositRate, withdrawalRate, enabled, symbol } = req.body || {};
  const $set = {};
  if (mode !== undefined) {
    if (!['AUTO', 'MANUAL'].includes(mode)) throw new AppError('mode must be AUTO or MANUAL', 400, 'INVALID_MODE');
    $set.mode = mode;
  }
  for (const [key, val] of [['depositRate', depositRate], ['withdrawalRate', withdrawalRate]]) {
    if (val === undefined) continue;
    if (val === null) { $set[key] = null; continue; }
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) {
      throw new AppError(`${key} must be a positive number`, 400, 'INVALID_RATE');
    }
    $set[key] = n;
  }
  if (enabled !== undefined) $set.enabled = !!enabled;
  if (symbol !== undefined) $set.symbol = String(symbol);
  $set.updatedBy = req.userId;

  const before = await ExchangeRate.findOne({ quoteCurrency: code }).lean();
  const after = await ExchangeRate.findOneAndUpdate(
    { quoteCurrency: code },
    { $set, $setOnInsert: { baseCurrency: fx.BASE, quoteCurrency: code } },
    { new: true, upsert: true }
  );

  // MANUAL with no usable rate would fail at quote time with a confusing
  // error; catch it here, where the admin can still act on it.
  if (after.mode === 'MANUAL' && !(after.depositRate > 0) && !(after.withdrawalRate > 0)) {
    throw new AppError(
      `${code} is set to MANUAL but has no deposit or withdrawal rate configured.`,
      400,
      'RATE_NOT_CONFIGURED'
    );
  }

  await _audit(req, 'FX_RATE_UPDATED', code, { before, after: after.toObject() });
  sendSuccess(res, after);
});

/** GET /admin/fx/payment-methods */
const adminListMethods = asyncHandler(async (req, res) => {
  sendSuccess(res, await PaymentMethod.find({}).sort({ sortOrder: 1, name: 1 }).lean());
});

/** PUT /admin/fx/payment-methods/:code */
const adminUpsertMethod = asyncHandler(async (req, res) => {
  const code = String(req.params.code || '').toUpperCase();
  if (!code) throw new AppError('code is required', 400, 'INVALID_CODE');

  const b = req.body || {};
  const $set = {};
  if (b.name !== undefined) $set.name = String(b.name).trim();
  if (b.enabled !== undefined) $set.enabled = !!b.enabled;
  if (b.supportsDeposit !== undefined) $set.supportsDeposit = !!b.supportsDeposit;
  if (b.supportsWithdrawal !== undefined) $set.supportsWithdrawal = !!b.supportsWithdrawal;
  if (b.instructions !== undefined) $set.instructions = String(b.instructions);
  if (b.sortOrder !== undefined) $set.sortOrder = Number(b.sortOrder) || 0;

  if (b.supportedCurrencies !== undefined) {
    if (!Array.isArray(b.supportedCurrencies)) {
      throw new AppError('supportedCurrencies must be an array', 400, 'INVALID_CURRENCIES');
    }
    $set.supportedCurrencies = [...new Set(b.supportedCurrencies.map((c) => String(c).toUpperCase()))];
  }
  for (const key of ['depositFee', 'withdrawalFee']) {
    if (b[key] === undefined) continue;
    const percent = Number(b[key]?.percent) || 0;
    const fixed = Number(b[key]?.fixed) || 0;
    if (percent < 0 || fixed < 0) throw new AppError(`${key} cannot be negative`, 400, 'INVALID_FEE');
    if (percent >= 100) throw new AppError(`${key}.percent must be below 100`, 400, 'INVALID_FEE');
    $set[key] = { percent, fixed };
  }
  for (const key of ['minAmount', 'maxAmount']) {
    if (b[key] === undefined) continue;
    $set[key] = b[key] === null ? null : Number(b[key]);
  }

  const before = await PaymentMethod.findOne({ code }).lean();
  const after = await PaymentMethod.findOneAndUpdate(
    { code },
    { $set, $setOnInsert: { code, name: $set.name || code } },
    { new: true, upsert: true }
  );
  await _audit(req, 'FX_PAYMENT_METHOD_UPDATED', code, { before, after: after.toObject() });
  sendSuccess(res, after);
});

module.exports = {
  listDisplayCurrencies,
  setDisplayCurrency,
  listPaymentMethods,
  quote,
  adminListRates,
  adminUpsertRate,
  adminListMethods,
  adminUpsertMethod,
};
