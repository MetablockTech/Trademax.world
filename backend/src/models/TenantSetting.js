const mongoose = require('mongoose');

/**
 * A broker's own copy of a per-broker setting (services/systemSettings
 * TENANT_KEYS) — its footer, knowledge base, service times, where its clients
 * pay, its referral and copy-trading terms. The platform's own values stay in
 * SystemSetting; a broker without a row here gets the code default, never the
 * platform's stored value.
 */
const tenantSettingSchema = new mongoose.Schema(
  {
    tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true },
    key: { type: String, required: true },
    value: mongoose.Schema.Types.Mixed,
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

tenantSettingSchema.index({ tenantId: 1, key: 1 }, { unique: true });

module.exports = mongoose.model('TenantSetting', tenantSettingSchema);
