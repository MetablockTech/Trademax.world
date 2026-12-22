const mongoose = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

/**
 * RecommendedMarket — the admin-curated "Recommended" market set.
 *
 * Drives BOTH the top ticker strip and the "Recommended" tab in the client's
 * market selector. There are NO hard-coded showcase symbols anywhere — the
 * strip renders exactly these rows, in `sortOrder`, so an admin reorder /
 * add / remove is reflected end-to-end.
 *
 *   symbol     instrument symbol (must match an Instrument.symbol)
 *   sortOrder  ascending display order (drag-and-drop in the admin)
 *   isActive   soft on/off without losing the configured position
 *
 * Each broker curates its own set (a new broker starts with a copy of the
 * platform's — services/tenantCatalogue).
 */
const recommendedMarketSchema = new mongoose.Schema(
  {
    // Unique per broker (index below).
    // No single-field index: the per-broker unique index below starts with this
    // field and serves its lookups — and a plain one here would carry the same
    // name as the old platform-wide unique index, which the migration's
    // --indexes step then cannot create beside it (it drops that one after).
    symbol: { type: String, required: true, uppercase: true, trim: true },
    sortOrder: { type: Number, default: 0, index: true },
    isActive: { type: Boolean, default: true, index: true },
  },
  { timestamps: true }, // createdAt / updatedAt
);

recommendedMarketSchema.plugin(tenantScope, { owner: [], indexes: [{ sortOrder: 1 }], site: true });
recommendedMarketSchema.index({ symbol: 1, tenantId: 1 }, { unique: true });

module.exports = mongoose.model('RecommendedMarket', recommendedMarketSchema);
