/**
 * Plan bootstrap — runs on server start to guarantee the canonical
 * subscription plans exist in MongoDB. Upserts the four canonical plans
 * (FREE / PREMIUM / VIP / POSTPAID) so a code-level redefinition lands
 * in a running DB without needing ops to re-seed. Stale plans (e.g. the
 * old GOLD tier) get soft-disabled so they vanish from the pricing page
 * but historical subscriptions keep a foreign-key target.
 *
 * Every broker has its own copy of the catalogue (Plan is tenant-scoped):
 * the same canonical refresh runs for each one, and a new broker gets its
 * set the moment it is created (ensurePlansFor, from tenantCatalogue).
 * Queries here name the broker explicitly — boot runs outside any request.
 */
const { Plan } = require('../models/Subscription');
const Tenant = require('../models/Tenant');

const DEFAULT_PLANS = [
  {
    code: 'FREE',
    name: 'Free',
    description: 'Get started with zero maintenance fee.',
    monthlyPrice: '0',
    yearlyPrice: '0',
    sortOrder: 1,
    isActive: true,
    limits: {
      maxAccounts: 2,
      maxDevices: 3,
      defaultLeverage: 100,
      maxLeverageOverride: null,
      withdrawalDailyLimit: null,
    },
    features: {
      feeDiscountPercent: '0',
      apiAccess: false,
      prioritySupport: false,
      copyTradingEnabled: false,
      affiliateBonus: '0',
      customSupport: false,
      postPaid: false,
      maintenanceFee: false,
    },
    highlights: [
      'Zero maintenance fee',
      '2 trading accounts',
      'All instruments',
      '24/7 access',
      '3 devices login at a time',
      'Standard support',
    ],
  },
  {
    code: 'PREMIUM',
    name: 'Premium',
    description: 'For active traders. API access, more accounts.',
    monthlyPrice: '33',
    yearlyPrice: '100',
    sortOrder: 2,
    badge: 'Most Popular',
    isActive: true,
    limits: {
      maxAccounts: 5,
      maxDevices: 10,
      defaultLeverage: 200,
      maxLeverageOverride: null,
      withdrawalDailyLimit: null,
    },
    features: {
      feeDiscountPercent: '0',
      apiAccess: true,
      prioritySupport: false,
      copyTradingEnabled: false,
      affiliateBonus: '0',
      customSupport: false,
      postPaid: false,
      maintenanceFee: false,
    },
    highlights: [
      'Zero maintenance fee',
      '5 trading accounts',
      'All instruments',
      '24/7 access',
      'API access',
      '10 devices login at a time',
      'Standard support',
    ],
  },
  {
    code: 'VIP',
    name: 'VIP',
    description: 'Elite traders. Higher account & device limits.',
    monthlyPrice: '49',
    yearlyPrice: '499',
    sortOrder: 3,
    isActive: true,
    limits: {
      maxAccounts: 10,
      maxDevices: 20,
      defaultLeverage: 500,
      maxLeverageOverride: 500,
      withdrawalDailyLimit: null,
    },
    features: {
      feeDiscountPercent: '0',
      apiAccess: true,
      prioritySupport: false,
      copyTradingEnabled: false,
      affiliateBonus: '0',
      customSupport: false,
      postPaid: false,
      maintenanceFee: false,
    },
    highlights: [
      'Zero maintenance fee',
      '10 trading accounts',
      'All instruments',
      '24/7 access',
      'API access',
      '20 devices login at a time',
      'Standard support',
    ],
  },
  {
    code: 'POSTPAID',
    name: 'Post Paid',
    description: 'Pay-as-you-trade. Unlimited everything, dedicated support.',
    monthlyPrice: '0', // billed per-trade — price column shows "Post charges"
    yearlyPrice: '0',
    sortOrder: 4,
    isActive: true,
    limits: {
      maxAccounts: null, // null = unlimited
      maxDevices: null,
      defaultLeverage: 500,
      maxLeverageOverride: 500,
      withdrawalDailyLimit: null,
    },
    features: {
      feeDiscountPercent: '0',
      apiAccess: true,
      prioritySupport: true,
      copyTradingEnabled: false,
      affiliateBonus: '0',
      customSupport: true, // dedicated manager
      postPaid: true,
      maintenanceFee: true,
    },
    // Billing formula:
    //   monthly_bill = max(50, 2 * devices_used + 4 * accounts_used)
    // i.e. usage charges only kick in once they exceed the $50 minimum.
    postPaidRates: {
      perDevicePerMonth: '2',
      perAccountPerMonth: '4',
      minimumMonthlyFee: '50',
      currency: 'USD',
    },
    highlights: [
      '$2 per device / month',
      '$4 per account / month',
      'Minimum $50/month maintenance fee',
      'Unlimited trading accounts',
      'Unlimited devices login at a time',
      'All instruments',
      '24/7 access',
      'API access',
      'Dedicated support',
    ],
  },
];

// One broker's plans. The platform's include rows from before tenancy that
// have no tenantId yet (the backfill gives them DEFAULT).
const ownedBy = (tenant) => (tenant.isDefault
  ? { $or: [{ tenantId: tenant._id }, { tenantId: null }] }
  : { tenantId: tenant._id });

/** Insert one broker's missing canonical plans and refresh the rest. */
async function ensurePlansFor(tenant) {
  let inserted = 0;
  let updated = 0;
  for (const p of DEFAULT_PLANS) {
    const existing = await Plan.findOne({ code: p.code, ...ownedBy(tenant) }).setOptions({ tenant: false });
    if (!existing) {
      await Plan.create(tenant._id ? { ...p, tenantId: tenant._id } : p);
      inserted++;
      console.log(`[planBootstrap] inserted missing plan: ${p.code} (${tenant.code})`);
    } else {
      // Refresh canonical fields so a redefinition (new price, new
      // limits, new highlights) propagates without manual DB surgery.
      // Admin-tweakable cosmetic fields (badge text, icon, accentColor)
      // are NOT overwritten so dashboard customisations survive.
      Object.assign(existing, {
        name: p.name,
        description: p.description,
        monthlyPrice: p.monthlyPrice,
        yearlyPrice: p.yearlyPrice,
        sortOrder: p.sortOrder,
        isActive: p.isActive,
        limits: { ...existing.limits?.toObject?.() ?? existing.limits, ...p.limits },
        features: { ...existing.features?.toObject?.() ?? existing.features, ...p.features },
        highlights: p.highlights,
      });
      if (p.postPaidRates) {
        existing.postPaidRates = {
          ...(existing.postPaidRates?.toObject?.() ?? existing.postPaidRates ?? {}),
          ...p.postPaidRates,
        };
      }
      if (p.badge && !existing.badge) existing.badge = p.badge;
      await existing.save();
      updated++;
    }
  }
  return { inserted, updated };
}

async function ensureDefaultPlans() {
  // Every broker, the platform first. No tenant at all (the tenant bootstrap
  // failed) → the platform's plans, as before tenancy.
  const tenants = await Tenant.find().sort({ isDefault: -1, createdAt: 1 }).select('_id isDefault code').lean();
  const targets = tenants.length ? tenants : [{ _id: null, isDefault: true, code: 'DEFAULT' }];
  let inserted = 0;
  let updated = 0;
  for (const t of targets) {
    const r = await ensurePlansFor(t);
    inserted += r.inserted;
    updated += r.updated;
  }

  // Retire the legacy GOLD plan if it's still hanging around. Soft-disable
  // (not delete) so existing Subscription docs that reference it keep an
  // intact foreign key for historical reporting.
  // The platform's own legacy row only — a broker may have its own GOLD.
  const platform = targets.find((t) => t.isDefault) || { _id: null, isDefault: true };
  const golds = await Plan.find({ code: 'GOLD', isActive: true, ...ownedBy(platform) }).setOptions({ tenant: false });
  for (const gold of golds) {
    gold.isActive = false;
    await gold.save();
    console.log('[planBootstrap] retired legacy plan: GOLD');
  }

  console.log(
    `[planBootstrap] inserted ${inserted} plan(s), refreshed ${updated} canonical plan(s)`
  );
}

module.exports = { ensureDefaultPlans, ensurePlansFor, DEFAULT_PLANS };
