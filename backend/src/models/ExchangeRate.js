/**
 * ExchangeRate — one row per quote currency against the platform base (USD).
 *
 * Two rates per currency on purpose. A broker's deposit and withdrawal rates
 * are a commercial decision, not a market observation: taking INR in at ₹90/$
 * and paying it back out at ₹88/$ is the spread the business runs on. Storing
 * a single "rate" would force one of those two flows to be wrong.
 *
 * `mode` decides where the number comes from:
 *   AUTO   — the live provider (services/currencyService). depositRate and
 *            withdrawalRate are ignored; the live rate is used for both.
 *   MANUAL — the stored rates are used verbatim and the live provider is NOT
 *            consulted at all. That is the whole point of manual mode: an
 *            admin who pins a rate must get exactly that rate, even if the
 *            market moves or the provider goes down.
 *
 * This table is configuration, NOT history. A rate here can change at any
 * time; what a deposit or withdrawal actually used is snapshotted onto that
 * transaction (fxRateUsed / rateSource) so a historical record never
 * re-prices itself when an admin edits this row.
 */
const mongoose = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

const exchangeRateSchema = new mongoose.Schema(
  {
    // Always the platform base. Present so the pair is self-describing in
    // exports and so a future non-USD base does not need a migration.
    baseCurrency: { type: String, default: 'USD', uppercase: true, trim: true },
    // Unique per broker (index below).
    // No single-field index: the per-broker unique index below starts with this
    // field and serves its lookups — and a plain one here would carry the same
    // name as the old platform-wide unique index, which the migration's
    // --indexes step then cannot create beside it (it drops that one after).
    quoteCurrency: { type: String, required: true, uppercase: true, trim: true },

    // Display metadata, so the UI does not carry a hardcoded currency table.
    symbol: { type: String, default: '' },
    // Off hides the currency everywhere — display picker, deposit and
    // withdrawal currency lists. It does not touch existing transactions.
    enabled: { type: Boolean, default: true, index: true },

    mode: { type: String, enum: ['AUTO', 'MANUAL'], default: 'AUTO' },

    // Units of quoteCurrency per 1 baseCurrency. USD→INR at ₹90 is 90.
    // Used only when mode === 'MANUAL'.
    depositRate: { type: Number, default: null },
    withdrawalRate: { type: Number, default: null },

    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

// Per broker: its deposit / withdrawal rates are its own commercial decision
// (a new broker starts with a copy of the platform's: services/tenantCatalogue).
exchangeRateSchema.plugin(tenantScope, { owner: [], indexes: [{ enabled: 1 }], site: true });
exchangeRateSchema.index({ quoteCurrency: 1, tenantId: 1 }, { unique: true });

module.exports = mongoose.model('ExchangeRate', exchangeRateSchema);
