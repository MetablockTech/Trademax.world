/**
 * PaymentMethod — a funding rail (Bank Transfer, UPI, USDT, …) with the
 * currencies it can actually settle in and what the platform charges on it.
 *
 * Currencies live HERE rather than globally because they are a property of the
 * rail, not of the platform: a UPI rail settles INR and nothing else, while a
 * crypto rail settles USDT and nothing else. Offering a user a currency their
 * chosen method cannot pay out in produces a stuck withdrawal.
 *
 * Fees are percent AND fixed, applied together (percent of amount, plus the
 * fixed component), because real rails charge both — a card might be 2% + $0.30.
 * Either can be zero. Deposit and withdrawal are configured separately since
 * they are usually different, and often only one direction is charged.
 */
const mongoose = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

const feeSchema = new mongoose.Schema(
  {
    // Percent of the gross amount, e.g. 2 for 2%.
    percent: { type: Number, default: 0, min: 0 },
    // Flat component, charged in the platform base currency (USD) so a single
    // configured value behaves identically no matter which currency the user
    // funds in.
    fixed: { type: Number, default: 0, min: 0 },
  },
  { _id: false }
);

const paymentMethodSchema = new mongoose.Schema(
  {
    // Unique per broker (index below): each broker runs its own rails.
    // No single-field index: the per-broker unique index below starts with this
    // field and serves its lookups — and a plain one here would carry the same
    // name as the old platform-wide unique index, which the migration's
    // --indexes step then cannot create beside it (it drops that one after).
    code: { type: String, required: true, uppercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    // Which direction(s) this rail can be used for. A rail that only takes
    // money in must not appear in the withdrawal form.
    supportsDeposit: { type: Boolean, default: true },
    supportsWithdrawal: { type: Boolean, default: true },

    // Currency codes this rail settles in. Empty = none configured, which the
    // service treats as "unusable" rather than "all" — silently accepting an
    // unconfigured rail is how a deposit ends up in a currency nobody can pay
    // back out.
    supportedCurrencies: { type: [String], default: [] },

    depositFee: { type: feeSchema, default: () => ({}) },
    withdrawalFee: { type: feeSchema, default: () => ({}) },

    // Optional per-rail bounds, in the transaction currency.
    minAmount: { type: Number, default: null },
    maxAmount: { type: Number, default: null },

    enabled: { type: Boolean, default: true, index: true },
    sortOrder: { type: Number, default: 0 },
    instructions: { type: String, default: '' },
  },
  { timestamps: true }
);

// Codes are stored uppercase; compare case-insensitively on the way in.
paymentMethodSchema.methods.supports = function supports(currency) {
  const c = String(currency || '').toUpperCase();
  return this.supportedCurrencies.some((x) => String(x).toUpperCase() === c);
};

// Each broker's own rails, fees and bounds — its clients pay the broker
// (a new broker starts with a copy of the platform's: services/tenantCatalogue).
paymentMethodSchema.plugin(tenantScope, { owner: [], indexes: [{ sortOrder: 1 }], site: true });
paymentMethodSchema.index({ code: 1, tenantId: 1 }, { unique: true });

module.exports = mongoose.model('PaymentMethod', paymentMethodSchema);
