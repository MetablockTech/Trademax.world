/**
 * WithdrawalMethod — a destination a user has registered and had verified,
 * and the ONLY place their money may be sent.
 *
 * The rule this exists to enforce: a withdrawal names a saved method by id;
 * it never carries a destination. Before this, createWithdrawal took the bank
 * account, UPI id or wallet address straight from the request body, so anyone
 * who could call the API could send a user's balance anywhere — the account
 * holder's own verification never entered into it. Destination now resolves
 * server-side from a row that was verified out-of-band.
 *
 * A verified destination is never edited in place (see `archive`). Editing
 * would let a verified row silently point somewhere new, which is exactly the
 * attack verification is meant to stop: pass verification with your own
 * account, then change the number. Changing a destination means a new row and
 * a new verification.
 *
 * Fields are stored whole because payouts have to be executed against them,
 * but nothing here should reach a client unmasked — use `toSafeJSON()`.
 */
const mongoose = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

const STATUS = ['PENDING', 'VERIFIED', 'REJECTED', 'BLOCKED', 'ARCHIVED'];
// CUSTOM = a destination on a rail the admin described (Admin → Payments →
// Withdrawal details): a custom rail, or a fixed one whose fields were edited.
const TYPES = ['BANK', 'UPI', 'CRYPTO', 'CUSTOM'];

const withdrawalMethodSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    // Extensible by design — a new rail is a new enum entry plus a branch in
    // _validateShape and _mask, not a new table.
    type: { type: String, enum: TYPES, required: true },
    // User's own name for it ("Salary account"), shown in the picker.
    label: { type: String, trim: true, maxlength: 60, default: '' },

    status: { type: String, enum: STATUS, default: 'PENDING', index: true },

    // BANK
    accountHolderName: { type: String, trim: true, default: null },
    bankName: { type: String, trim: true, default: null },
    accountNumber: { type: String, trim: true, default: null },
    ifsc: { type: String, trim: true, uppercase: true, default: null },

    // UPI
    upiId: { type: String, trim: true, default: null },

    // CRYPTO
    network: { type: String, trim: true, uppercase: true, default: null }, // TRC20, ERC20, …
    walletAddress: { type: String, trim: true, default: null },

    // CUSTOM — the rail it belongs to (a fixed id like 'UPI', or the admin's
    // custom[].id) and that rail's name when it was saved. The field SCHEMA
    // lives in the admin's config; the values live here.
    methodKey: { type: String, trim: true, default: null },
    methodLabel: { type: String, trim: true, default: null },
    // field key → the user's value, and → the label the admin gave it then.
    details: { type: Map, of: String, default: undefined },
    detailLabels: { type: Map, of: String, default: undefined },
    // Which keys were marked sensitive WHEN THIS WAS SAVED. Snapshotted, not
    // re-read: un-ticking "Sensitive" later must not unmask values a user
    // gave under the promise of masking.
    sensitiveKeys: { type: [String], default: undefined },

    verifiedAt: { type: Date, default: null },
    verifiedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    rejectionReason: { type: String, default: null },
    // Last time a withdrawal actually used this destination — lets an admin
    // spot a dormant method being revived.
    lastUsedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

// The three lookups this collection serves: a user's list, their usable ones,
// and duplicate detection per rail.
withdrawalMethodSchema.index({ userId: 1, status: 1 });
withdrawalMethodSchema.index({ userId: 1, type: 1 });

/** Only a VERIFIED method may receive money. Everything else is refused. */
withdrawalMethodSchema.methods.isUsable = function isUsable() {
  return this.status === 'VERIFIED';
};

/** The payout rail this destination is on — its type, or a CUSTOM row's methodKey. */
withdrawalMethodSchema.methods.rail = function rail() {
  return this.type === 'CUSTOM' ? String(this.methodKey || 'CUSTOM') : this.type;
};

const _detailsObject = (m) => (m ? Object.fromEntries(m instanceof Map ? m : Object.entries(m)) : {});

/** Last-4 style masking. Never send a full destination to a client. */
function maskTail(value, keep = 4) {
  const s = String(value || '');
  if (s.length <= keep) return '*'.repeat(s.length);
  return `${'*'.repeat(Math.min(8, s.length - keep))}${s.slice(-keep)}`;
}

withdrawalMethodSchema.methods.masked = function masked() {
  if (this.type === 'BANK') return `${this.bankName || 'Bank'} ${maskTail(this.accountNumber)}`;
  if (this.type === 'UPI') {
    const [name, host] = String(this.upiId || '').split('@');
    return `${String(name).slice(0, 2)}${'*'.repeat(Math.max(2, String(name).length - 2))}@${host || ''}`;
  }
  if (this.type === 'CRYPTO') {
    const a = String(this.walletAddress || '');
    return `${this.network || ''} ${a.slice(0, 4)}…${a.slice(-4)}`.trim();
  }
  if (this.type === 'CUSTOM') {
    const d = _detailsObject(this.details);
    const sens = new Set(this.sensitiveKeys || []);
    // The account identifier is the field marked sensitive — show that one,
    // masked. Otherwise the first value given.
    const k = Object.keys(d).find((x) => sens.has(x)) || Object.keys(d)[0];
    if (!k) return '—';
    return sens.has(k) ? maskTail(d[k]) : String(d[k]);
  }
  return '—';
};

/** The filled fields with every sensitive value masked — for any list. */
withdrawalMethodSchema.methods.safeDetails = function safeDetails() {
  if (this.type !== 'CUSTOM') return undefined;
  const d = _detailsObject(this.details);
  const sens = new Set(this.sensitiveKeys || []);
  const out = {};
  for (const [k, v] of Object.entries(d)) out[k] = sens.has(k) ? maskTail(v) : v;
  return out;
};

/**
 * What a client is allowed to see. Full account numbers, UPI ids and wallet
 * addresses stay server-side: the user picks a method by id, so the client has
 * no reason to hold the destination, and anything it holds can leak.
 */
withdrawalMethodSchema.methods.toSafeJSON = function toSafeJSON() {
  return {
    id: String(this._id),
    type: this.type,
    label: this.label || this.masked(),
    masked: this.masked(),
    status: this.status,
    isVerified: this.status === 'VERIFIED',
    network: this.type === 'CRYPTO' ? this.network : undefined,
    // The rail, for matching a destination to the rail it pays out on.
    rail: this.rail(),
    methodKey: this.type === 'CUSTOM' ? this.methodKey : undefined,
    methodLabel: this.type === 'CUSTOM' ? this.methodLabel : undefined,
    details: this.safeDetails(),
    detailLabels: this.type === 'CUSTOM' ? _detailsObject(this.detailLabels) : undefined,
    rejectionReason: this.status === 'REJECTED' ? this.rejectionReason : undefined,
    createdAt: this.createdAt,
    verifiedAt: this.verifiedAt,
    lastUsedAt: this.lastUsedAt,
  };
};

/**
 * The destination copied onto a withdrawal at creation time.
 *
 * Snapshotted rather than referenced so archiving or replacing a method later
 * cannot retarget a payout that is already in flight — the request keeps
 * paying where it was approved to pay.
 */
withdrawalMethodSchema.methods.destinationSnapshot = function destinationSnapshot() {
  if (this.type === 'BANK') {
    return {
      type: 'BANK',
      accountHolderName: this.accountHolderName,
      bankName: this.bankName,
      accountNumber: this.accountNumber,
      ifsc: this.ifsc,
    };
  }
  if (this.type === 'UPI') return { type: 'UPI', upiId: this.upiId };
  if (this.type === 'CUSTOM') {
    // In full — this copy is what the payout is executed against.
    return {
      type: 'CUSTOM',
      methodKey: this.methodKey,
      methodLabel: this.methodLabel,
      details: _detailsObject(this.details),
      detailLabels: _detailsObject(this.detailLabels),
      sensitiveKeys: [...(this.sensitiveKeys || [])],
    };
  }
  return { type: 'CRYPTO', network: this.network, walletAddress: this.walletAddress };
};

// Tenant ownership: tenantId, stamping and (when enforced) read scoping.
withdrawalMethodSchema.plugin(tenantScope);

module.exports = mongoose.model('WithdrawalMethod', withdrawalMethodSchema);
module.exports.STATUS = STATUS;
module.exports.TYPES = TYPES;
