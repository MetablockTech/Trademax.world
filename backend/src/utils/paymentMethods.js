/**
 * Payout rails — which ones a user may withdraw to, and what each asks for.
 *
 * One admin record, `deposit.paymentDetails`, describes every rail: the fixed
 * ones by id (UPI, BANK, …) and the admin's own under `custom[]`. Its deposit
 * side says where clients SEND money; its withdrawal side says which rails pay
 * out and what a payout destination on each must contain (`withdrawalFields`).
 *
 * The admin console mirrors these rules (admin/src/utils/withdrawalRails.js)
 * for its Payments page, and the app draws its withdrawal form from the
 * fields the server sends; if they disagreed a user would fill one set of
 * fields while the server demanded another. tests/withdrawalSchema.test.js
 * checks them on the same inputs. Change one, change the other.
 *
 * Fees, limits and settlement currencies are NOT here: they live on the
 * PaymentMethod model and are applied by fxQuote.service.
 */
const systemSettings = require('../services/systemSettings.service');

/** The rails the admin page lists by id. */
const FIXED_METHOD_IDS = ['UPI', 'BANK', 'CRYPTO', 'SKRILL', 'NETELLER', 'RAZORPAY'];

const FIXED_METHOD_LABELS = {
  UPI: 'UPI',
  BANK: 'Bank transfer',
  CRYPTO: 'Crypto',
  SKRILL: 'Skrill',
  NETELLER: 'Neteller',
  RAZORPAY: 'Razorpay',
};

/**
 * Rails with their own columns on WithdrawalMethod and their own validated
 * form (IFSC format, a UPI id's '@', a wallet address's length). They keep
 * that form until the admin describes the rail's fields — then the admin's
 * fields win, here and in the app alike.
 */
const NATIVE_DESTINATION_RAILS = new Set(['UPI', 'BANK', 'CRYPTO']);

/**
 * Rails that stay closed for payouts until the admin opens them. Razorpay is a
 * deposit gateway: it has no deposit-side switch in this record to fall back
 * on, and money cannot be paid out through it unless the admin says how.
 */
const WITHDRAWAL_OFF_BY_DEFAULT = new Set(['RAZORPAY']);

const MAX_WITHDRAWAL_FIELDS = 12;

/**
 * What a rail asks for when the admin has switched it on for payouts but not
 * said what to collect. Offering it with one generic input beats hiding it: a
 * Shown switch that silently does nothing reads as a broken switch.
 */
const DEFAULT_WITHDRAWAL_FIELDS = Object.freeze([
  Object.freeze({ key: 'account_address', label: 'Account / address', required: true, sensitive: true }),
]);

/**
 * Is this rail open for `kind` ('deposit' | 'withdrawal')?
 *
 * Deposit and withdrawal are separate switches. `withdrawalEnabled` absent
 * falls back to the deposit one, so a record saved before the switch existed
 * behaves as it did — except for a rail that is off for payouts by default.
 */
function railEnabled(cfg, kind, railId) {
  if (String(kind).toLowerCase() !== 'withdrawal') return !cfg || cfg.enabled !== false;
  if (cfg && cfg.withdrawalEnabled !== undefined && cfg.withdrawalEnabled !== null) {
    return cfg.withdrawalEnabled !== false;
  }
  if (WITHDRAWAL_OFF_BY_DEFAULT.has(String(railId || '').toUpperCase())) return false;
  return !cfg || cfg.enabled !== false;
}

/**
 * The storage key for one admin-defined field. The admin types a LABEL; the
 * user's value is stored under this slug of it (or under the key the field was
 * first saved with, so renaming a label does not orphan values already given).
 */
function withdrawalFieldKey(f) {
  return String((f && (f.key || f.label)) || '')
    .trim().toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
}

/**
 * The fields a payout destination on this rail needs, or null when the rail
 * keeps its own built-in form.
 *
 *   admin described the rail      → those fields, on ANY rail
 *   untouched UPI / BANK / CRYPTO → null (the built-in form, as today)
 *   untouched other rail          → DEFAULT_WITHDRAWAL_FIELDS (one generic,
 *                                   required, sensitive "Account / address")
 */
function withdrawalSchema(railId, cfg) {
  const given = Array.isArray(cfg && cfg.withdrawalFields)
    ? cfg.withdrawalFields.filter((f) => f && String(f.label || '').trim() && withdrawalFieldKey(f))
    : [];
  if (given.length) return given;
  if (NATIVE_DESTINATION_RAILS.has(String(railId || '').toUpperCase())) return null;
  return DEFAULT_WITHDRAWAL_FIELDS.map((f) => ({ ...f }));
}

/**
 * May a user add a destination on — and so withdraw through — this rail?
 * Open for payouts AND something to ask: its built-in form, the admin's
 * fields, or the generic field.
 */
function withdrawalOffered(railId, cfg) {
  if (!railEnabled(cfg, 'withdrawal', railId)) return false;
  const schema = withdrawalSchema(railId, cfg);
  return schema === null || schema.length > 0;
}

/**
 * Every rail in the record, in the order the admin page shows them, with its
 * withdrawal schema. `offered` says whether a user may withdraw through it.
 */
function listWithdrawalRails(details) {
  const src = details && typeof details === 'object' ? details : {};
  const out = [];
  for (const id of FIXED_METHOD_IDS) {
    const cfg = src[id];
    out.push({
      id,
      label: FIXED_METHOD_LABELS[id] || id,
      native: NATIVE_DESTINATION_RAILS.has(id),
      schema: withdrawalSchema(id, cfg),
      offered: withdrawalOffered(id, cfg),
    });
  }
  for (const c of Array.isArray(src.custom) ? src.custom : []) {
    if (!c || !c.id || !String(c.label || '').trim()) continue;
    out.push({
      id: String(c.id),
      label: String(c.label),
      native: false,
      schema: withdrawalSchema(c.id, c),
      offered: withdrawalOffered(c.id, c),
    });
  }
  return out;
}

/**
 * Check a user's values against a rail's schema.
 *
 * @returns {{ok: true, details, detailLabels, sensitiveKeys} | {ok: false, error, code}}
 *   `details` holds only the schema's own keys — anything else the caller
 *   sent is dropped, so a user cannot invent fields.
 */
function validateWithdrawalDetails(schema, values) {
  const given = values && typeof values === 'object' ? values : {};
  const details = {};
  const detailLabels = {};
  const sensitiveKeys = [];
  for (const f of Array.isArray(schema) ? schema : []) {
    const key = withdrawalFieldKey(f);
    if (!key) continue;
    const val = String(given[key] == null ? '' : given[key]).trim().slice(0, 200);
    if (!val && f.required !== false) {
      return { ok: false, error: `${String(f.label).trim()} is required`, code: 'FIELD_REQUIRED' };
    }
    if (val) {
      details[key] = val;
      detailLabels[key] = String(f.label).trim();
    }
    if (f.sensitive) sensitiveKeys.push(key);
  }
  if (!Object.keys(details).length) {
    return { ok: false, error: 'Fill in your withdrawal details.', code: 'DETAILS_REQUIRED' };
  }
  return { ok: true, details, detailLabels, sensitiveKeys };
}

/**
 * Clean an admin's field list for storage: labels trimmed and capped, flags
 * coerced, blank rows dropped, and every field given a stable unique `key`.
 * A field keeps the key it already had (so values users saved under it stay
 * readable after the label is reworded); a new one gets a slug of its label.
 */
function sanitizeWithdrawalFields(list) {
  if (!Array.isArray(list)) return [];
  const used = new Set();
  const out = [];
  for (const f of list.slice(0, MAX_WITHDRAWAL_FIELDS)) {
    const label = String((f && f.label) || '').trim().slice(0, 40);
    if (!label) continue;
    let key = withdrawalFieldKey({ key: f && f.key, label });
    if (!key) continue;
    if (used.has(key)) {
      let n = 2;
      while (used.has(`${key.slice(0, 37)}_${n}`)) n += 1;
      key = `${key.slice(0, 37)}_${n}`;
    }
    used.add(key);
    out.push({ key, label, required: f.required !== false, sensitive: !!(f && f.sensitive) });
  }
  return out;
}

/** The rail a saved destination belongs to: its type, or a CUSTOM row's methodKey. */
function railOfMethod(m) {
  if (!m) return null;
  return m.type === 'CUSTOM' ? String(m.methodKey || '') : String(m.type || '');
}

/** This broker's record, read through the request's tenant context. */
async function loadPaymentDetails() {
  return (await systemSettings.getSetting('deposit.paymentDetails')) || {};
}

/**
 * Resolve a rail id to its config. Fixed rails by id; the admin's own by
 * their `custom[].id` (exact — custom ids are case-sensitive).
 *
 * @returns {Promise<{id, label, cfg, native}|null>}
 */
async function findRail(railId) {
  const want = String(railId || '').trim();
  if (!want) return null;
  const details = await loadPaymentDetails();
  const fixed = FIXED_METHOD_IDS.find((id) => id === want.toUpperCase());
  if (fixed) {
    return { id: fixed, label: FIXED_METHOD_LABELS[fixed], cfg: details[fixed], native: NATIVE_DESTINATION_RAILS.has(fixed) };
  }
  const c = (Array.isArray(details.custom) ? details.custom : []).find((x) => x && String(x.id) === want);
  return c ? { id: String(c.id), label: String(c.label || c.id), cfg: c, native: false } : null;
}

module.exports = {
  FIXED_METHOD_IDS,
  FIXED_METHOD_LABELS,
  NATIVE_DESTINATION_RAILS,
  WITHDRAWAL_OFF_BY_DEFAULT,
  MAX_WITHDRAWAL_FIELDS,
  DEFAULT_WITHDRAWAL_FIELDS,
  railEnabled,
  withdrawalFieldKey,
  withdrawalSchema,
  withdrawalOffered,
  listWithdrawalRails,
  validateWithdrawalDetails,
  sanitizeWithdrawalFields,
  railOfMethod,
  loadPaymentDetails,
  findRail,
};
