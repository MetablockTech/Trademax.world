const mongoose = require('mongoose');

/**
 * A white-label broker's own payment gateway — its clients' online deposits
 * are paid into the BROKER's account, never the platform's.
 *
 * One row per broker. The platform (DEFAULT) has none: its keys stay in the
 * server's env (services/paymentService). Secrets are stored only as
 * AES-256-GCM payloads (services/broker/tokenEncryption, bound to this broker
 * and field) plus a masked tail for the console; the plaintext never leaves
 * services/paymentGateway.
 *
 * Not tenant-scoped by the plugin: the tenantId here is the key, set and
 * read explicitly, like TenantSetting.
 */
const tenantGatewaySchema = new mongoose.Schema(
  {
    tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true, unique: true },
    provider: { type: String, enum: ['none', 'razorpay'], default: 'none' },
    razorpay: {
      keyId: { type: String, default: '' }, // public — sent to the checkout
      keySecret: { type: String, default: '' }, // encrypted payload
      keySecretMasked: { type: String, default: '' },
      webhookSecret: { type: String, default: '' }, // encrypted payload
      webhookSecretMasked: { type: String, default: '' },
    },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.model('TenantGateway', tenantGatewaySchema);
