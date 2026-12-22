const mongoose = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

/**
 * Signal — a research call the broker's desk publishes to its clients:
 * BUY/SELL a symbol at an entry, with a stop-loss and up to three targets.
 *
 * Each broker publishes its own (tenant-scoped, a site's content). The worker
 * (services/signal.service.trackSignals) follows every ACTIVE signal against
 * the live price: each target reached raises `targetsHit`; the last target
 * closes it TARGET_HIT, the stop closes it SL_HIT, `expiresAt` closes it
 * EXPIRED. The desk can also close one by hand (CLOSED) or withdraw it
 * (CANCELLED).
 *
 * source TECHNICAL = the levels came from the Technical Analysis engine
 * (services/technicals.service) and `technicals` keeps the reading they came
 * from; MANUAL = the analyst's own levels.
 */
const STATUSES = ['ACTIVE', 'TARGET_HIT', 'SL_HIT', 'EXPIRED', 'CLOSED', 'CANCELLED'];

const signalSchema = new mongoose.Schema(
  {
    symbol: { type: String, required: true, uppercase: true, trim: true, index: true },
    instrumentName: { type: String, default: null },
    side: { type: String, enum: ['BUY', 'SELL'], required: true },
    entry: { type: Number, required: true },
    stopLoss: { type: Number, required: true },
    targets: { type: [Number], required: true },
    timeframe: { type: String, default: '1h' },
    note: { type: String, default: '' },
    source: { type: String, enum: ['MANUAL', 'TECHNICAL'], default: 'MANUAL' },
    technicals: { type: mongoose.Schema.Types.Mixed, default: null },

    status: { type: String, enum: STATUSES, default: 'ACTIVE', index: true },
    targetsHit: { type: Number, default: 0 },
    lastTargetHitAt: { type: Date, default: null },
    priceAtPublish: { type: Number, default: null },
    closedAt: { type: Date, default: null },
    closePrice: { type: Number, default: null },
    closeNote: { type: String, default: null },
    expiresAt: { type: Date, default: null, index: true },

    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    createdByName: { type: String, default: null },
  },
  { timestamps: true }
);

signalSchema.plugin(tenantScope, { owner: [], indexes: [{ status: 1, createdAt: -1 }], site: true });
signalSchema.index({ status: 1, symbol: 1 });

signalSchema.statics.STATUSES = STATUSES;

module.exports = mongoose.model('Signal', signalSchema);
