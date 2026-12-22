/**
 * A new broker's starting catalogue — given once, when the broker is created,
 * and the broker's own to edit from then on:
 *   - subscription plans: the canonical set (planBootstrap), as every broker
 *     has, refreshed with the rest on each boot;
 *   - recommended markets: a copy of the platform's current list, so the
 *     broker's ticker strip and market selector are not empty on day one;
 *   - exchange rates and payment methods: a copy of the platform's, so its
 *     clients can deposit from day one. The rates, fees and bounds are then
 *     the broker's commercial decision — its clients pay the broker;
 *   - account plans (Phase 5): a copy of the platform's, trading rules
 *     included (fees, leverage, minimum deposit) — then the broker's own;
 *   - a Terms & Conditions CMS page (utils/termsAndConditions).
 * Global alerts start empty: the platform's announcements are its own.
 *
 * Safe to run again: copies only what the broker does not have yet.
 */
const RecommendedMarket = require('../models/RecommendedMarket');
const ExchangeRate = require('../models/ExchangeRate');
const PaymentMethod = require('../models/PaymentMethod');
const AccountPlan = require('../models/AccountPlan');
const { ensurePlansFor } = require('./planBootstrap');
const tenantService = require('./tenantService');

// What a copy leaves behind: identity, ownership, audit fields.
const DROP = ['_id', '__v', 'tenantId', 'createdAt', 'updatedAt', 'updatedBy'];

/** Copy the platform's rows of `Model` (keyed by `key`) that `tenant` lacks. */
async function copyFromPlatform(Model, key, tenant) {
  const def = await tenantService.defaultTenant();
  if (!def || String(def.id) === String(tenant._id)) return 0;
  const [platform, own] = await Promise.all([
    Model.find({ $or: [{ tenantId: def.id }, { tenantId: null }] })
      .setOptions({ tenant: false }).sort({ createdAt: 1 }).lean(),
    Model.find({ tenantId: tenant._id }).setOptions({ tenant: false }).distinct(key),
  ]);
  const have = new Set(own);
  const rows = platform
    .filter((r) => !have.has(r[key]))
    .map((r) => {
      const copy = { ...r };
      for (const f of DROP) delete copy[f];
      return { ...copy, tenantId: tenant._id };
    });
  if (rows.length) await Model.insertMany(rows);
  return rows.length;
}

const copyRecommendedMarkets = (tenant) => copyFromPlatform(RecommendedMarket, 'symbol', tenant);

/** Seed `tenant` (a Tenant document or { _id, code, isDefault }). */
async function seedNewBroker(tenant) {
  const plans = await ensurePlansFor({ _id: tenant._id, code: tenant.code, isDefault: !!tenant.isDefault });
  return {
    plans: plans.inserted,
    recommendedMarkets: await copyRecommendedMarkets(tenant),
    exchangeRates: await copyFromPlatform(ExchangeRate, 'quoteCurrency', tenant),
    paymentMethods: await copyFromPlatform(PaymentMethod, 'code', tenant),
    accountPlans: await copyFromPlatform(AccountPlan, 'code', tenant),
    // The spec's Terms & Conditions, as the broker's own CMS page (app: Legal & info).
    termsPage: (await require('../utils/termsAndConditions')
      .ensureTermsPage({ tenantId: tenant._id, log: () => {} })).created,
  };
}

module.exports = { seedNewBroker, copyRecommendedMarkets, copyFromPlatform };
