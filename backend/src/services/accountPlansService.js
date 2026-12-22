/**
 * accountPlansService — central read/cache layer for the AccountPlan
 * collection. The matching engine + order controller hit this on every
 * order, so caching matters. Refresh is forced by the admin write paths
 * (any CRUD on plans calls invalidate() before returning).
 *
 * Also owns the bootstrap: on server boot, inserts the 6 canonical
 * plans (Standard / Standard IC / Pro / Pro IC / Free / Free IC) if
 * none exist yet. Existing plans are left untouched so admin tweaks
 * survive restarts.
 *
 * Per broker (Phase 5): each white-label broker has its own catalogue —
 * its own fees, leverage and minimum deposits. Every read names whose:
 * `tenantId` (the account's — the engine settles outside any request), else
 * the request's broker, else the platform. Cached per broker.
 */
const AccountPlan = require('../models/AccountPlan');
const Tenant = require('../models/Tenant');

const CACHE_TTL_MS = 60 * 1000; // 1 minute — short enough that admin
                                // edits propagate quickly even if
                                // invalidate() somehow isn't called.

const _caches = new Map(); // 'platform' | brokerId → { plans, byCode, at }

/**
 * Whose catalogue: `tenantId` if given, else the request's tenant; the
 * platform's (DEFAULT, or none) under the key 'platform'.
 */
async function _owner(tenantId) {
  const tenantService = require('./tenantService');
  const id = tenantId || require('../context/tenantContext').currentTenantId();
  if (!id) return 'platform';
  const def = await tenantService.defaultTenant();
  return def && String(def.id) === String(id) ? 'platform' : String(id);
}

async function _load(owner) {
  const hit = _caches.get(owner);
  if (hit && (Date.now() - hit.at) <= CACHE_TTL_MS) return hit;
  const filter = owner === 'platform'
    ? await require('./tenantService').rowsOf(((await require('./tenantService').defaultTenant()) || {}).id)
    : { tenantId: owner };
  const plans = await AccountPlan.find(filter).setOptions({ tenant: false }).sort({ sortOrder: 1, createdAt: 1 }).lean();
  const entry = { plans, byCode: new Map(plans.map((p) => [p.code, p])), at: Date.now() };
  _caches.set(owner, entry);
  return entry;
}

/** Force a refresh on the next read — one broker's, or all. Call from admin write paths. */
function invalidate() {
  _caches.clear();
}

/** Get all plans (active + inactive) from cache. Used by admin. */
async function getAllCached(tenantId) {
  return (await _load(await _owner(tenantId))).plans;
}

/** Get only active plans, sorted. Used by public Plans page + account picker. */
async function getActiveCached(tenantId) {
  return (await _load(await _owner(tenantId))).plans.filter((p) => p.isActive);
}

/** Resolve a single plan by code (case-insensitive). Returns null if missing. */
async function getByCode(code, tenantId) {
  if (!code) return null;
  return (await _load(await _owner(tenantId))).byCode.get(String(code).toUpperCase()) || null;
}

// ── Canonical 6-tier seed ──────────────────────────────────────────
// Canonical 6-tier catalogue. Refreshed on every boot — admin tweaks
// to non-canonical fields (icon, accentColor, badge text) are preserved;
// canonical pricing/fee/leverage fields are reset to these values.
const SEED_PLANS = [
  {
    code: 'STANDARD',
    name: 'Standard',
    description: 'Low minimum deposit, percentage fee. Made for all traders.',
    minDeposit: 100,
    maxLeverage: 100,           // capped at 1:100
    feeKind: 'PCT_OF_VALUE',
    feeValue: 0.00005,           // 0.005% of trade value
    lossWaive: false,
    buyCloseOnly: false,
    feeDisplay: '0.005% of trade value',
    supportLabel: 'Standard support',
    sortOrder: 1,
    isActive: true,
  },
  {
    code: 'STANDARD_IC',
    name: 'IC',
    description: 'Lowest minimum deposit · buy-only entries.',
    minDeposit: 10,
    maxLeverage: null,           // unlimited
    feeKind: 'PCT_OF_VALUE',
    feeValue: 0.00005,
    lossWaive: false,
    buyCloseOnly: true,
    feeDisplay: '0.005% of trade value',
    supportLabel: 'Standard support',
    sortOrder: 2,
    isActive: true,
  },
  {
    code: 'PRO',
    name: 'Pro',
    description: 'Flat per-trade fee — best for high-volume traders.',
    minDeposit: 500,
    maxLeverage: null,
    feeKind: 'FIXED_PER_TRADE',
    feeValue: 0.1,
    lossWaive: false,
    buyCloseOnly: false,
    feeDisplay: '$0.10 fixed per trade',
    supportLabel: 'Standard support',
    sortOrder: 3,
    isActive: true,
  },
  {
    code: 'PRO_IC',
    name: 'Pro IC',
    description: 'Flat per-trade fee · buy-only entries.',
    minDeposit: 300,
    maxLeverage: null,
    feeKind: 'FIXED_PER_TRADE',
    feeValue: 0.1,
    lossWaive: false,
    buyCloseOnly: true,
    feeDisplay: '$0.10 fixed per trade',
    supportLabel: 'Standard support',
    sortOrder: 4,
    isActive: true,
  },
  {
    code: 'FREE',
    name: 'Free',
    description: '1% of profit. Zero fee on losing trades.',
    minDeposit: 1000,
    maxLeverage: null,
    feeKind: 'PCT_OF_PROFIT',
    feeValue: 0.01,
    lossWaive: true,
    buyCloseOnly: false,
    feeDisplay: '1% of profit · zero fee for losing trades',
    supportLabel: 'Standard support',
    sortOrder: 5,
    isActive: true,
    isPopular: true,
    badge: 'Most Popular',
  },
  {
    code: 'FREE_IC',
    name: 'Free IC',
    description: '1% of profit · zero fee on losses · buy-only entries.',
    minDeposit: 800,
    maxLeverage: null,
    feeKind: 'PCT_OF_PROFIT',
    feeValue: 0.01,
    lossWaive: true,
    buyCloseOnly: true,
    feeDisplay: '1% of profit · zero fee for losing trades',
    supportLabel: 'Standard support',
    sortOrder: 6,
    isActive: true,
  },
];

/**
 * Bootstrap canonical plans. Inserts any missing tier with the full
 * SEED values on first run. For EXISTING plans, only refreshes labels
 * and sort order — admin-owned trading rules (minDeposit, maxLeverage,
 * fee*, buyCloseOnly, lossWaive) are preserved so an admin override
 * in the dashboard survives a restart.
 *
 * If you intentionally want a code-level spec change to land on
 * existing rows, do it via the admin endpoint or a one-off migration
 * script — not via this boot path.
 */
async function ensureDefaultPlans() {
  // Every broker's catalogue, the platform first. The platform's includes
  // rows from before tenancy (no tenantId — the backfill gives them DEFAULT).
  const tenants = await Tenant.find().sort({ isDefault: -1, createdAt: 1 }).select('_id isDefault code').lean();
  const targets = tenants.length ? tenants : [{ _id: null, isDefault: true, code: 'DEFAULT' }];
  let inserted = 0;
  let refreshed = 0;
  for (const t of targets) {
    const own = t.isDefault ? { $or: [{ tenantId: t._id }, { tenantId: null }] } : { tenantId: t._id };
    for (const p of SEED_PLANS) {
      const existing = await AccountPlan.findOne({ code: p.code, ...own }).setOptions({ tenant: false });
      if (!existing) {
        await AccountPlan.create(t._id ? { ...p, tenantId: t._id } : p);
        inserted++;
        console.log(`[accountPlansBootstrap] inserted ${p.code} (${t.code})`);
        continue;
      }
      // Refresh ONLY labels / display fields. Trading-rule fields
      // (minDeposit, maxLeverage, feeKind, feeValue, feeDisplay,
      // buyCloseOnly, lossWaive) are admin-owned — leave them alone.
      existing.name = p.name;
      existing.description = p.description;
      existing.sortOrder = p.sortOrder;
      existing.isActive = p.isActive;
      if (p.supportLabel) existing.supportLabel = p.supportLabel;
      if (p.isPopular !== undefined && existing.isPopular === undefined) {
        existing.isPopular = p.isPopular;
      }
      if (p.badge && !existing.badge) existing.badge = p.badge;
      await existing.save();
      refreshed++;
    }
  }
  console.log(
    `[accountPlansBootstrap] inserted ${inserted} · refreshed labels on ${refreshed} plan(s) (admin trading rules preserved)`
  );

  invalidate();
}

module.exports = {
  SEED_PLANS,
  ensureDefaultPlans,
  getAllCached,
  getActiveCached,
  getByCode,
  invalidate,
};
