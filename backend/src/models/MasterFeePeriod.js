/**
 * MasterFeePeriod — one calendar month of performance fee for one strategy.
 *
 * WHY this exists: today a master's fee is credited to their wallet the moment
 * each profitable copied trade closes (copyEarningsService). That rewards a
 * master who is overall LOSING, because they still collect on the individual
 * winners. The agreed model is instead: bucket the fee by month, and at month
 * end release it only if the master is genuinely profitable including charges.
 *
 * This model is the ledger for that. It is built by AGGREGATING the existing
 * CopyTradeEarnings rows — it does not move money on its own, so it can be
 * rebuilt at any time and reconciles against the source of truth.
 *
 *   PENDING   month is still open, or closed and awaiting evaluation
 *   ELIGIBLE  evaluated and qualified — this is what the master may withdraw
 *   RELEASED  paid out to the master's wallet
 *   REJECTED  evaluated and did NOT qualify — locked, never released
 *
 * REJECTED is terminal by design: the rule is that a losing month's fee is
 * forfeited rather than carried forward.
 */
const mongoose = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

const masterFeePeriodSchema = new mongoose.Schema(
  {
    masterId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    boxId:    { type: mongoose.Schema.Types.ObjectId, ref: 'CopyBox', required: true, index: true },

    // 'YYYY-MM' in UTC — the bucket key. String so it sorts and groups without
    // any date maths, and so a month boundary can never drift with a timezone.
    period: { type: String, required: true, index: true },

    collectedUsd: { type: Number, default: 0 },  // fee earned inside this month
    withdrawnUsd: { type: Number, default: 0 },  // of the above, already paid out
    earningsCount: { type: Number, default: 0 },

    status: {
      type: String,
      enum: ['PENDING', 'ELIGIBLE', 'RELEASED', 'REJECTED'],
      default: 'PENDING',
      index: true,
    },

    // The number the decision was made on, kept so a payout dispute can be
    // answered without recomputing history.
    evaluatedPnlUsd: { type: Number, default: 0 },
    evaluatedAt:     { type: Date, default: null },
    releasedAt:      { type: Date, default: null },
    reason:          { type: String, default: '' },
  },
  { timestamps: true }
);

// One bucket per strategy per month — makes the aggregation an idempotent upsert.
masterFeePeriodSchema.index({ boxId: 1, period: 1 }, { unique: true });
masterFeePeriodSchema.index({ masterId: 1, period: -1 });
masterFeePeriodSchema.index({ status: 1, period: -1 });

// Tenant ownership: tenantId, stamping and (when enforced) read scoping.
masterFeePeriodSchema.plugin(tenantScope, { owner: ['masterId'] });

module.exports = mongoose.model('MasterFeePeriod', masterFeePeriodSchema);
