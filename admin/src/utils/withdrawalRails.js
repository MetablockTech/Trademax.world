/**
 * Payout rails — which ones a user may withdraw to, and what each asks for.
 *
 * The admin console's copy of backend/src/utils/paymentMethods.js (the admin
 * builds from its own folder, so it cannot import the backend's). Here it decides what the
 * Payments page shows: whether a rail is Shown for payouts, and whether users
 * can actually withdraw through it yet. backend/tests/withdrawalSchema.test.js
 * runs both on the same inputs. Change one, change both.
 */

export const FIXED_RAIL_IDS = ['UPI', 'BANK', 'CRYPTO', 'SKRILL', 'NETELLER', 'RAZORPAY'];

export const FIXED_RAIL_LABELS = {
  UPI: 'UPI',
  BANK: 'Bank transfer',
  CRYPTO: 'Crypto',
  SKRILL: 'Skrill',
  NETELLER: 'Neteller',
  RAZORPAY: 'Razorpay',
};

/** Display only — the icon and one-line description each fixed rail gets in a picker. */
export const RAIL_META = {
  UPI: { emoji: '📱', blurb: 'Instant · to your UPI ID' },
  BANK: { emoji: '🏦', blurb: 'NEFT / IMPS · 1-24 hrs' },
  CRYPTO: { emoji: '🪙', blurb: 'USDT · TRC20 / ERC20 / BEP20' },
  SKRILL: { emoji: '💳', blurb: 'e-wallet' },
  NETELLER: { emoji: '💳', blurb: 'e-wallet' },
  RAZORPAY: { emoji: '⚡', blurb: 'Gateway' },
};

/** Rails with their own built-in form, until the admin describes their fields. */
export const NATIVE_DESTINATION_RAILS = new Set(['UPI', 'BANK', 'CRYPTO']);

/** Closed for payouts until the admin opens them (Razorpay is a deposit gateway). */
export const WITHDRAWAL_OFF_BY_DEFAULT = new Set(['RAZORPAY']);

/** What a rail switched on for payouts asks for until the admin says otherwise. */
export const DEFAULT_WITHDRAWAL_FIELDS = Object.freeze([
  Object.freeze({ key: 'account_address', label: 'Account / address', required: true, sensitive: true }),
]);

/** Open for `kind` ('deposit' | 'withdrawal')? Absent withdrawal switch → the deposit one. */
export function railEnabled(cfg, kind, railId) {
  if (String(kind).toLowerCase() !== 'withdrawal') return !cfg || cfg.enabled !== false;
  if (cfg && cfg.withdrawalEnabled !== undefined && cfg.withdrawalEnabled !== null) {
    return cfg.withdrawalEnabled !== false;
  }
  if (WITHDRAWAL_OFF_BY_DEFAULT.has(String(railId || '').toUpperCase())) return false;
  return !cfg || cfg.enabled !== false;
}

/** The key a field's value is stored under: its saved key, else a slug of its label. */
export function withdrawalFieldKey(f) {
  return String((f && (f.key || f.label)) || '')
    .trim().toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
}

/**
 * The fields a destination on this rail needs, or null for the built-in form.
 *   admin described the rail      → those fields, on ANY rail
 *   untouched UPI / BANK / CRYPTO → null (the built-in form)
 *   untouched other rail          → DEFAULT_WITHDRAWAL_FIELDS (one generic,
 *                                   required, sensitive "Account / address")
 */
export function withdrawalSchema(railId, cfg) {
  const given = Array.isArray(cfg && cfg.withdrawalFields)
    ? cfg.withdrawalFields.filter((f) => f && String(f.label || '').trim() && withdrawalFieldKey(f))
    : [];
  if (given.length) return given;
  if (NATIVE_DESTINATION_RAILS.has(String(railId || '').toUpperCase())) return null;
  return DEFAULT_WITHDRAWAL_FIELDS.map((f) => ({ ...f }));
}

/** Open for payouts AND something to ask: built-in form, the admin's fields, or the generic field. */
export function withdrawalOffered(railId, cfg) {
  if (!railEnabled(cfg, 'withdrawal', railId)) return false;
  const schema = withdrawalSchema(railId, cfg);
  return schema === null || schema.length > 0;
}

/** Every rail in the admin record, in the admin page's order, with its schema. */
export function listWithdrawalRails(details) {
  const src = details && typeof details === 'object' ? details : {};
  const out = [];
  for (const id of FIXED_RAIL_IDS) {
    const cfg = src[id];
    out.push({
      id,
      label: FIXED_RAIL_LABELS[id] || id,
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

/** The rails a user may withdraw through, with display bits for a picker. */
export function offeredWithdrawalRails(details) {
  const custom = new Map(((details && details.custom) || []).filter(Boolean).map((c) => [String(c.id), c]));
  return listWithdrawalRails(details)
    .filter((r) => r.offered)
    .map((r) => ({
      ...r,
      emoji: RAIL_META[r.id]?.emoji || custom.get(r.id)?.emoji || '💳',
      blurb: RAIL_META[r.id]?.blurb || 'Manual payout',
    }));
}

/** Same checks, same messages, as the server. */
export function validateWithdrawalDetails(schema, values) {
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

/** The rail a saved destination is on — its type, or a CUSTOM row's methodKey. */
export function railOfMethod(m) {
  if (!m) return null;
  return m.type === 'CUSTOM' ? String(m.methodKey || '') : String(m.type || '');
}

/** A saved destination's rail name for display ("CUSTOM" means nothing to a user). */
export function methodRailLabel(m) {
  if (!m) return '';
  if (m.type === 'CUSTOM') return m.methodLabel || FIXED_RAIL_LABELS[m.methodKey] || m.methodKey || 'Custom';
  return m.type;
}
