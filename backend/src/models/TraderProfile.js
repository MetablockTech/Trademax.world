const mongoose = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

/**
 * TraderProfile — the public-facing master-trader record. Lives 1:1
 * with a User, but kept separate so the leaderboard query stays cheap:
 * stats are denormalised here and incremented on each closed trade.
 *
 *   isPublic    — opt-in flag; only listed on the leaderboard when true
 *   riskBadge   — admin/self-set bucket; 'LOW' | 'MEDIUM' | 'HIGH'
 *   totalTrades — lifetime closed-trade counter
 *   wins        — lifetime profitable closed-trade counter
 *   roiPct      — running approximation: cumulativeReturn / initialEquity * 100
 *   followers   — denormalised count (kept in sync by copyTradingService)
 */
const traderProfileSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true, index: true },
    displayName: { type: String, default: '' },
    avatarUrl:   { type: String, default: '' },
    bio:         { type: String, default: '' },
    isPublic:    { type: Boolean, default: false, index: true },
    riskBadge:   { type: String, enum: ['LOW', 'MEDIUM', 'HIGH'], default: 'MEDIUM' },

    // Denormalised stats — updated on each closed trade in
    // copyTradingService.onMasterTradeClosed().
    totalTrades:    { type: Number, default: 0 },
    wins:           { type: Number, default: 0 },
    cumulativePnl:  { type: String, default: '0' }, // signed string-decimal in USD
    initialEquity:  { type: String, default: '1000' }, // ROI denominator
    roiPct:         { type: Number, default: 0 },
    followers:      { type: Number, default: 0, index: true },

    // Performance fee this master charges followers on PROFITABLE copied
    // trades — percent of follower realized profit. null → use the platform
    // default (systemSettings 'copyTrading.defaultPerformanceFee'). Always
    // clamped to [copyTrading.minFee, copyTrading.maxFee] when applied.
    performanceFeePercent: { type: Number, default: null },

    // ── Admin master-control (Admin → Master & Strategy Management) ──
    // ACTIVE     — trading and earning normally
    // RESTRICTED — kept visible, but no NEW followers may copy this master
    // SUSPENDED  — hidden from discovery; existing copies are stopped
    status: { type: String, enum: ['ACTIVE', 'RESTRICTED', 'SUSPENDED'], default: 'ACTIVE', index: true },

    // Tier badge. Recomputed from followers + lifetime fee unless an admin
    // pins one manually, which is what `levelLocked` records.
    level:       { type: String, enum: ['BRONZE', 'SILVER', 'GOLD', 'DIAMOND'], default: 'BRONZE', index: true },
    levelLocked: { type: Boolean, default: false },

    // Admin-pinned to the top of the master list.
    pinned: { type: Boolean, default: false, index: true },

    // Revenue lock — when true, monthly fee periods never auto-release even if
    // the master qualifies. Used to freeze a payout during an investigation.
    revenueLocked: { type: Boolean, default: false },
  },
  { timestamps: true }
);

traderProfileSchema.virtual('winRate').get(function () {
  if (!this.totalTrades) return 0;
  return (this.wins / this.totalTrades) * 100;
});
traderProfileSchema.set('toJSON', { virtuals: true });
traderProfileSchema.set('toObject', { virtuals: true });

// Tenant ownership: tenantId, stamping and (when enforced) read scoping.
traderProfileSchema.plugin(tenantScope);

module.exports = mongoose.model('TraderProfile', traderProfileSchema);
