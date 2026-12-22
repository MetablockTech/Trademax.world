const mongoose = require('mongoose');

/**
 * A white-label broker's own liquidity-provider accounts — where its A-book
 * flow is hedged. Never the platform's: the platform's LP keys stay in the
 * server env (adapters/lp), and a broker without its own keys cannot run
 * A-book or Hybrid at all.
 *
 * One row per broker. Secrets are AES-256-GCM payloads
 * (services/broker/tokenEncryption, bound to this broker, provider and
 * field) with a masked tail for the console; the plaintext exists only in
 * services/tenantLp, for the duration of a call. Account ids and base URLs
 * are not secret.
 *
 * Not tenant-scoped by the plugin: tenantId is the key, read explicitly.
 */
const tenantLpSchema = new mongoose.Schema(
  {
    tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true, unique: true },
    oanda: {
      apiKey: { type: String, default: '' }, // encrypted payload
      apiKeyMasked: { type: String, default: '' },
      accountId: { type: String, default: '' },
      baseUrl: { type: String, default: '' }, // '' → the adapter's (practice) default
    },
    binance: {
      apiKey: { type: String, default: '' }, // encrypted payload
      apiKeyMasked: { type: String, default: '' },
      apiSecret: { type: String, default: '' }, // encrypted payload
      apiSecretMasked: { type: String, default: '' },
      baseUrl: { type: String, default: '' },
    },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.model('TenantLp', tenantLpSchema);
