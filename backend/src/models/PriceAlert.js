const mongoose = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

/**
 * A user's alert on one instrument (doc §7.14).
 *
 * Since the TradingView-style alerts, an alert is a list of `conditions`
 * (all must hold at once) on a bar `interval`, fired according to `trigger`
 * until `expiresAt`, delivered on `channels`. utils/alertSpec defines the
 * vocabulary and validates input; services/alertEngine evaluates it.
 *
 * `direction` / `targetPrice` / `repeatable` are the original shape. Alerts
 * created before conditions existed carry only those and are evaluated
 * through alertSpec.specOf; new single price alerts fill them too so older
 * clients can still list them.
 */
const seriesSchema = new mongoose.Schema(
  {
    id: { type: String, required: true },
    output: String,
    period: Number,
    fast: Number,
    slow: Number,
    signal: Number,
    stddev: Number,
    kPeriod: Number,
    dPeriod: Number,
  },
  { _id: false }
);

const conditionSchema = new mongoose.Schema(
  {
    left: { type: seriesSchema, required: true },
    operator: { type: String, required: true },
    rightKind: { type: String, enum: ['VALUE', 'SERIES', null], default: null },
    value: Number,
    right: seriesSchema,
    upper: Number,
    lower: Number,
    bars: Number,
  },
  { _id: false }
);

const priceAlertSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    symbol: { type: String, required: true, index: true },

    conditions: { type: [conditionSchema], default: undefined },
    interval: { type: String, enum: ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w'], default: '1m' },
    trigger: { type: String, enum: ['ONCE', 'ONCE_PER_BAR', 'ONCE_PER_BAR_CLOSE', 'ONCE_PER_MINUTE'], default: 'ONCE' },
    // null = open-ended.
    expiresAt: { type: Date, default: null },
    // What the notification says; null = alertSpec.defaultMessage.
    message: { type: String, default: null },
    channels: {
      app: { type: Boolean, default: true },   // bell + mobile push
      toast: { type: Boolean, default: true }, // on-screen popup on the web
      email: { type: Boolean, default: false },
    },
    // The conditions in words, kept for lists that do not want to rebuild it.
    summary: { type: String, default: null },

    // When it was created or last re-armed — a bar that closed before this
    // is never evaluated, and a crossing needs to be seen after it.
    armedAt: { type: Date, default: Date.now },
    triggerCount: { type: Number, default: 0 },
    // Open time of the bar it last fired on (per-bar triggers, survives restarts).
    lastFiredBarTime: { type: Number, default: null },
    expiredAt: { type: Date, default: null },

    // ─── original shape (still written for single price alerts) ───
    direction: { type: String, enum: ['ABOVE', 'BELOW', null], default: null },
    targetPrice: { type: String, default: null },
    repeatable: { type: Boolean, default: false },
    note: String,

    isActive: { type: Boolean, default: true, index: true },
    triggeredAt: Date,
    triggeredPrice: String,
  },
  { timestamps: true }
);

priceAlertSchema.index({ userId: 1, isActive: 1 });
priceAlertSchema.index({ symbol: 1, isActive: 1 });
priceAlertSchema.index({ isActive: 1, expiresAt: 1 });

// Tenant ownership: tenantId, stamping and (when enforced) read scoping.
priceAlertSchema.plugin(tenantScope);

module.exports = mongoose.model('PriceAlert', priceAlertSchema);
