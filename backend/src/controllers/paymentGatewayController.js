/**
 * A white-label broker's own payment gateway — GET / PUT /api/admin/payment-gateway.
 *
 * Its clients' online deposits are paid into the broker's Razorpay account,
 * with the broker's keys (services/paymentGateway). The broker's owner sets
 * them in its console; the platform's SUPER_ADMIN may too, switched to that
 * broker. Secrets are write-only: they are encrypted on the way in and only
 * a masked tail ever comes back out.
 *
 * The platform's own keys are not here — they live in the server's env, and
 * this endpoint only reports them as configured or not.
 */
const Tenant = require('../models/Tenant');
const TenantGateway = require('../models/TenantGateway');
const { AuditLog } = require('../models');
const { sendSuccess, asyncHandler, AppError } = require('../utils/errors');
const { isTopAdmin } = require('../utils/roles');
const { currentBroker } = require('../context/tenantContext');
const paymentService = require('../services/paymentService');
const paymentGateway = require('../services/paymentGateway');
const tokens = require('../services/broker/tokenEncryption.service');

const KEY_ID = /^rzp_(test|live)_[A-Za-z0-9]{6,}$/;

function topAdminOnly(req) {
  if (!isTopAdmin(req.user)) throw new AppError("Only the broker's owner can see or change its payment gateway", 403, 'FORBIDDEN');
}

async function shape(broker) {
  const [row, t] = await Promise.all([
    TenantGateway.findOne({ tenantId: broker.id }).lean(),
    Tenant.findById(broker.id).select('domains').lean(),
  ]);
  const rz = (row && row.razorpay) || {};
  const domain = (t && t.domains && t.domains[0]) || null;
  return {
    site: 'broker',
    provider: (row && row.provider) || 'none',
    razorpay: {
      keyId: rz.keyId || '',
      keySecretSet: !!rz.keySecret,
      keySecretMasked: rz.keySecretMasked || '',
      webhookSecretSet: !!rz.webhookSecret,
      webhookSecretMasked: rz.webhookSecretMasked || '',
    },
    // Where the broker points its Razorpay dashboard's webhook.
    webhookUrl: domain ? `https://${domain}/api/webhooks/razorpay` : null,
    // In production nothing is stored without a real encryption key.
    encryptionReady: tokens.isConfigured() || process.env.NODE_ENV !== 'production',
    updatedAt: (row && row.updatedAt) || null,
  };
}

const get = asyncHandler(async (req, res) => {
  topAdminOnly(req);
  const broker = currentBroker();
  if (!broker) {
    return sendSuccess(res, {
      site: 'platform',
      managedBy: 'server',
      provider: paymentService.getProvider(),
      keyId: process.env.RAZORPAY_KEY_ID || '',
    });
  }
  sendSuccess(res, await shape(broker));
});

// PUT { provider: 'none' | 'razorpay', razorpay: { keyId, keySecret?, webhookSecret? } }
// A secret left out (or blank) keeps the stored one.
const update = asyncHandler(async (req, res) => {
  topAdminOnly(req);
  const broker = currentBroker();
  if (!broker) {
    throw new AppError("The platform's payment keys are set in the server's environment", 403, 'PLATFORM_GATEWAY');
  }
  const b = req.body || {};
  const provider = String(b.provider || '').toLowerCase();
  if (!['none', 'razorpay'].includes(provider)) throw new AppError('provider must be none or razorpay', 400, 'INVALID_PROVIDER');

  const row = (await TenantGateway.findOne({ tenantId: broker.id })) || new TenantGateway({ tenantId: broker.id });
  const rz = b.razorpay || {};
  const changed = { keySecret: false, webhookSecret: false };

  if (rz.keyId !== undefined) {
    const keyId = String(rz.keyId).trim();
    if (keyId && !KEY_ID.test(keyId)) throw new AppError('That is not a Razorpay key id (rzp_live_… or rzp_test_…)', 400, 'INVALID_KEY_ID');
    row.razorpay.keyId = keyId;
  }
  for (const field of ['keySecret', 'webhookSecret']) {
    const value = rz[field] == null ? '' : String(rz[field]).trim();
    if (!value) continue;
    let sealed;
    try {
      sealed = await paymentGateway.seal(broker.id, field, value);
    } catch (e) {
      throw new AppError('Payment keys cannot be stored: encryption is not configured on this server.', 503, 'ENCRYPTION_NOT_CONFIGURED');
    }
    row.razorpay[field] = sealed.payload;
    row.razorpay[`${field}Masked`] = sealed.masked;
    changed[field] = true;
  }
  if (provider === 'razorpay' && (!row.razorpay.keyId || !row.razorpay.keySecret)) {
    throw new AppError('Razorpay needs a key id and a key secret', 400, 'GATEWAY_INCOMPLETE');
  }
  row.provider = provider;
  row.updatedBy = req.user._id;
  await row.save();
  paymentGateway.invalidate(broker.id);

  AuditLog.create({
    actorId: req.user._id,
    actorRole: req.user.role,
    action: 'PAYMENT_GATEWAY_UPDATED',
    targetType: 'TENANT',
    targetId: String(broker.id),
    // Never a secret — only which ones changed.
    metadata: { provider, keyId: row.razorpay.keyId, keySecretChanged: changed.keySecret, webhookSecretChanged: changed.webhookSecret },
    ip: req.ip,
    userAgent: req.get('user-agent'),
  }).catch(() => {});

  sendSuccess(res, await shape(broker));
});

module.exports = { get, update };
