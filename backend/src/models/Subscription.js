const mongoose = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

/**
 * Subscription Plans (doc §7.16).
 *
 * Each plan defines limits and benefits that gate features:
 *   - maxAccounts         : how many trading accounts user can create
 *   - maxLeverageOverride : raise leverage cap globally (null = use instrument default)
 *   - feeDiscountPercent  : % off commission/spread (e.g. 0.20 = 20% off)
 *   - apiAccess           : allow programmatic API key generation
 *   - prioritySupport     : flag picked up by helpdesk
 *   - copyTradingEnabled  : Phase 3 copy-trading access
 *   - withdrawalDailyLimit: USD daily cap, null = no extra cap
 *   - affiliateBonus      : additional % commission on this plan
 */
const planSchema = new mongoose.Schema(
  {
    // FREE, PREMIUM, VIP — unique per broker (index below): each broker has its own catalogue.
    code: { type: String, required: true, uppercase: true },
    name: { type: String, required: true },
    description: String,
    monthlyPrice: { type: String, default: '0' }, // USD per month, string for decimal precision
    yearlyPrice: { type: String, default: '0' },
    // Billing-cycle length — admin-configurable; drives the subscription expiry
    // date. `monthly`/`yearly` are the cycle VALUES expressed in `unit`
    // (MINUTES / HOURS / DAYS). Defaults: 30 / 365 DAYS. Set unit=MINUTES for
    // ultra-fast testing of the expiry → account-suspension flow.
    billingDays: {
      monthly: { type: Number, default: 30 },
      yearly: { type: Number, default: 365 },
      unit: { type: String, enum: ['MINUTES', 'HOURS', 'DAYS'], default: 'DAYS' },
    },
    isActive: { type: Boolean, default: true },
    sortOrder: { type: Number, default: 0 },

    limits: {
      // null = unlimited (POSTPAID).
      maxAccounts: { type: Number, default: 2 },
      maxDevices: { type: Number, default: 3 }, // concurrent logged-in devices
      maxLeverageOverride: { type: Number, default: null }, // @deprecated, kept for back-compat
      defaultLeverage: { type: Number, default: 100 },
      withdrawalDailyLimit: { type: String, default: null },
    },
    features: {
      feeDiscountPercent: { type: String, default: '0' }, // 0.00 to 1.00
      apiAccess: { type: Boolean, default: false },
      prioritySupport: { type: Boolean, default: false },
      copyTradingEnabled: { type: Boolean, default: false },
      affiliateBonus: { type: String, default: '0' },
      customSupport: { type: Boolean, default: false }, // dedicated account manager
      // POSTPAID-only — usage-based billing + monthly maintenance.
      postPaid: { type: Boolean, default: false },
      maintenanceFee: { type: Boolean, default: false },
    },

    // POSTPAID billing rules (only used when features.postPaid = true).
    // Monthly bill = max(minimumMonthlyFee,
    //                    perDevicePerMonth * devices_used
    //                  + perAccountPerMonth * accounts_used)
    // Stored as strings for decimal precision.
    postPaidRates: {
      perDevicePerMonth: { type: String, default: '0' },
      perAccountPerMonth: { type: String, default: '0' },
      minimumMonthlyFee: { type: String, default: '0' },
      currency: { type: String, default: 'USD' },
    },

    // Display in pricing page UI
    highlights: [String], // e.g. ["20% fee discount", "API access", "Priority support"]
    badge: String, // e.g. "Most Popular"
  },
  { timestamps: true }
);

const subscriptionSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    planId: { type: mongoose.Schema.Types.ObjectId, ref: 'Plan', required: true },
    planCode: { type: String, required: true, index: true }, // denormalized for fast checks
    status: {
      type: String,
      enum: ['ACTIVE', 'CANCELLED', 'EXPIRED', 'PENDING_PAYMENT', 'TRIAL'],
      default: 'ACTIVE',
      index: true,
    },
    billingCycle: { type: String, enum: ['MONTHLY', 'YEARLY', 'LIFETIME'], default: 'MONTHLY' },
    startedAt: { type: Date, default: Date.now },
    expiresAt: { type: Date, default: null }, // null = never expires (FREE / LIFETIME / POSTPAID)
    // Postpaid usage-billing anchor — the next monthly charge date (null for
    // prepaid plans). billPostpaid() bills once per cycle when this is due.
    nextBillingAt: { type: Date, default: null, index: true },
    cancelledAt: Date,
    cancelReason: String,
    autoRenew: { type: Boolean, default: true },

    // Last payment reference (when paid plans go through Razorpay/Stripe)
    lastPayment: {
      provider: String, // 'RAZORPAY' | 'STRIPE' | 'MANUAL'
      transactionId: String,
      amount: String,
      currency: { type: String, default: 'USD' },
      paidAt: Date,
    },
  },
  { timestamps: true }
);

// Tenant ownership: tenantId, stamping and (when enforced) read scoping.
// A plan belongs to the broker it was created in (no owner user).
planSchema.plugin(tenantScope, { owner: [], indexes: [{ sortOrder: 1 }], site: true });
planSchema.index({ code: 1, tenantId: 1 }, { unique: true });
subscriptionSchema.plugin(tenantScope);

module.exports = {
  Plan: mongoose.model('Plan', planSchema),
  Subscription: mongoose.model('Subscription', subscriptionSchema),
};
