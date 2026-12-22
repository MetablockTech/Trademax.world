/**
 * Whose payment account an online deposit is paid into.
 *
 * A white-label broker's clients pay through the broker's OWN Razorpay keys
 * (models/TenantGateway, secrets encrypted at rest) — the money lands in the
 * broker's account. They never fall back to the platform's keys: a broker
 * without keys has no online payment (manual deposits still work), and
 * outside production the mock stands in, as it does for the platform.
 *
 * The platform (DEFAULT) is unchanged: services/paymentService and the
 * server's RAZORPAY_* env.
 *
 *   forTenant(tenantId) / forUser(userId) → gateway:
 *     provider          'razorpay' | 'mock' | 'none'
 *     keyId             public key for the checkout
 *     isEnabled()
 *     createOrder({ amount, currency, metadata })
 *     verifyPayment({ orderId, paymentId, signature }) → { ok, reason? }
 *     webhookSecret     null when not configured
 */
const crypto = require('crypto');
const TenantGateway = require('../models/TenantGateway');
const paymentService = require('./paymentService');
const tenantService = require('./tenantService');
const tokens = require('./broker/tokenEncryption.service');

const isProduction = () => process.env.NODE_ENV === 'production';
const TTL_MS = 60 * 1000;
const cache = new Map(); // tenantId → { gateway, at }

const unavailable = () => {
  const err = new Error('Online payment is not available right now. Please use a manual deposit.');
  err.statusCode = 503;
  err.code = 'PAYMENT_UNAVAILABLE';
  return err;
};

/** The ciphertext of one secret is bound to its broker and field. */
const secretContext = (tenantId, field) => ({ userId: `tenant:${tenantId}`, broker: `razorpay:${field}` });

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a || ''), 'utf8');
  const y = Buffer.from(String(b || ''), 'utf8');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

const platformGateway = () => ({
  provider: paymentService.getProvider(),
  // Unset → undefined, so the order response drops it ("no real gateway").
  keyId: process.env.RAZORPAY_KEY_ID,
  isEnabled: () => paymentService.isEnabled(),
  createOrder: (args) => paymentService.createOrder(args),
  verifyPayment: (args) => paymentService.verifyPayment(args),
  webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || null,
});

const NONE = Object.freeze({
  provider: 'none',
  keyId: undefined,
  isEnabled: () => false,
  createOrder: async () => { throw unavailable(); },
  verifyPayment: async () => ({ ok: false, reason: 'Online payment is not configured' }),
  webhookSecret: null,
});

// Development only — the same auto-confirming stand-in the platform uses.
const MOCK = Object.freeze({
  provider: 'mock',
  keyId: undefined,
  isEnabled: () => true,
  createOrder: async ({ amount, currency = 'INR' }) => {
    if (isProduction()) throw unavailable();
    const fakeId = `mock_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
    return { orderId: fakeId, amount, currency, providerData: { mock: true } };
  },
  verifyPayment: async ({ orderId }) => (isProduction()
    ? { ok: false, reason: 'Online payment is not configured' }
    : { ok: true, transactionId: orderId, raw: { mock: true } }),
  webhookSecret: null,
});

const offline = () => (isProduction() ? NONE : MOCK);

function razorpayGateway({ keyId, keySecret, webhookSecret }) {
  // eslint-disable-next-line global-require
  const Razorpay = require('razorpay');
  const client = new Razorpay({ key_id: keyId, key_secret: keySecret });
  return {
    provider: 'razorpay',
    keyId,
    isEnabled: () => true,
    async createOrder({ amount, currency = 'INR', metadata = {} }) {
      const order = await client.orders.create({ amount: Math.round(Number(amount) * 100), currency, notes: metadata });
      return { orderId: order.id, amount, currency, providerData: { keyId, ...order } };
    },
    async verifyPayment({ orderId, paymentId, signature }) {
      const expected = crypto.createHmac('sha256', keySecret).update(`${orderId}|${paymentId}`).digest('hex');
      if (!safeEqual(expected, signature)) return { ok: false, reason: 'Invalid signature' };
      return { ok: true, transactionId: paymentId, raw: { orderId, paymentId } };
    },
    webhookSecret: webhookSecret || null,
  };
}

async function build(tenantId) {
  const row = await TenantGateway.findOne({ tenantId }).lean();
  const rz = row && row.razorpay;
  if (!row || row.provider !== 'razorpay' || !rz || !rz.keyId || !rz.keySecret) return offline();
  try {
    const keySecret = await tokens.decrypt(rz.keySecret, secretContext(tenantId, 'keySecret'));
    const webhookSecret = rz.webhookSecret
      ? await tokens.decrypt(rz.webhookSecret, secretContext(tenantId, 'webhookSecret'))
      : null;
    return razorpayGateway({ keyId: rz.keyId, keySecret, webhookSecret });
  } catch (e) {
    // Undecryptable (key rotated away, tampered row): no online payment —
    // never someone else's keys.
    console.warn(`[paymentGateway] broker ${tenantId}: gateway unusable — ${e.message}`);
    return NONE;
  }
}

/** The gateway that takes `tenantId`'s clients' money. */
async function forTenant(tenantId) {
  const def = await tenantService.defaultTenant();
  if (!tenantId || (def && String(def.id) === String(tenantId))) return platformGateway();
  const key = String(tenantId);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.gateway;
  const gateway = await build(key);
  cache.set(key, { gateway, at: Date.now() });
  return gateway;
}

/** The gateway that takes this user's money — their broker's. */
const forUser = async (userId) => forTenant(await tenantService.tenantIdForUser(userId));

/** Encrypt one secret for storage: { payload, masked }. */
async function seal(tenantId, field, plaintext) {
  const { payload, masked } = await tokens.encrypt(String(plaintext), secretContext(tenantId, field));
  return { payload, masked };
}

const invalidate = (tenantId) => (tenantId ? cache.delete(String(tenantId)) : cache.clear());

module.exports = { forTenant, forUser, seal, invalidate, safeEqual };
