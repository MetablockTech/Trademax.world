/**
 * Tenant lookups, cached — the request path and the write path both ask
 * "which tenant?" and neither may pay a Mongo round-trip for it each time.
 *
 *   ensureDefaultTenant()   boot: the platform's own tenant exists (idempotent)
 *   defaultTenant()         { id, code, isDefault } of DEFAULT
 *   resolveByHost(host)     the tenant a Host header belongs to; any host no
 *                           tenant claims — the platform's own domain, an IP,
 *                           localhost — is DEFAULT
 *   byId(id)                an ACTIVE tenant by id (cached), else null
 *   tenantIdForUser(id)     a user's tenant, for records written outside a
 *                           request (workers); users never change tenant, so
 *                           the answer is cached for good
 *   isEnforcing()           TENANCY_ENFORCE=true: reads are filtered by tenant
 *                           (models/plugins/tenantScope). Off in Phase 1 —
 *                           there is only DEFAULT until Phase 2.
 */
const mongoose = require('mongoose');

const Tenant = require('../models/Tenant');

const { normaliseHost } = Tenant;

const HOST_TTL_MS = 60 * 1000;
const USER_CACHE_MAX = 50000;

let defaultCache = null;
const hostCache = new Map(); // host → { tenant, at }
const userCache = new Map(); // userId → tenantId (string)

const plain = (doc) => (doc ? { id: String(doc._id), code: doc.code, name: doc.name, isDefault: !!doc.isDefault } : null);

async function ensureDefaultTenant() {
  const doc = await Tenant.findOneAndUpdate(
    { isDefault: true },
    { $setOnInsert: { code: 'DEFAULT', name: process.env.PLATFORM_NAME || 'Platform', isDefault: true, status: 'ACTIVE' } },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  ).lean();
  defaultCache = plain(doc);
  return defaultCache;
}

async function defaultTenant() {
  if (defaultCache) return defaultCache;
  const doc = await Tenant.findOne({ isDefault: true }).lean();
  defaultCache = plain(doc);
  return defaultCache;
}

async function resolveByHost(host) {
  const key = normaliseHost(host);
  const hit = hostCache.get(key);
  if (hit && Date.now() - hit.at < HOST_TTL_MS) return hit.tenant;
  let tenant = null;
  if (key) {
    const doc = await Tenant.findOne({ domains: key, status: 'ACTIVE' }).select('code name isDefault').lean();
    tenant = plain(doc);
  }
  if (!tenant) tenant = await defaultTenant();
  hostCache.set(key, { tenant, at: Date.now() });
  return tenant;
}

const idCache = new Map(); // tenantId → { tenant, at }

/** { id, code, isDefault } of an ACTIVE tenant by id, or null. */
async function byId(tenantId) {
  const key = String(tenantId || '');
  if (!mongoose.isValidObjectId(key)) return null;
  const hit = idCache.get(key);
  if (hit && Date.now() - hit.at < HOST_TTL_MS) return hit.tenant;
  const doc = await Tenant.findOne({ _id: key, status: 'ACTIVE' }).select('code name isDefault').lean();
  const tenant = plain(doc);
  idCache.set(key, { tenant, at: Date.now() });
  return tenant;
}

/**
 * A tenant by id WHATEVER its status — byId answers for active ones only
 * (host resolution must not serve a suspended broker). Work done for a
 * suspended broker's users (workers) and the SUPER_ADMIN's look at it still
 * belong to that broker: without this they ran unscoped, with the platform's
 * settings and plans.
 */
async function byIdAnyStatus(tenantId) {
  const key = String(tenantId || '');
  if (!mongoose.isValidObjectId(key)) return null;
  return (await byId(key)) || plain(await Tenant.findById(key).select('code name isDefault').lean());
}

/** A user's tenantId as a string; DEFAULT's for a user not yet migrated or not found. */
async function tenantIdForUser(userId) {
  if (!userId) return (await defaultTenant())?.id || null;
  const key = String(userId);
  if (userCache.has(key)) return userCache.get(key);
  let id = null;
  if (mongoose.isValidObjectId(key)) {
    const User = mongoose.model('User');
    // Across brokers on purpose: whose broker a user is must not depend on the
    // context asking — a filtered lookup from another broker's request found
    // nothing and cached DEFAULT for a real broker user, misfiling every row
    // stamped for them until a restart.
    const u = await User.findById(key).setOptions({ tenant: false }).select('tenantId').lean();
    id = u && u.tenantId ? String(u.tenantId) : null;
  }
  if (!id) id = (await defaultTenant())?.id || null;
  if (userCache.size >= USER_CACHE_MAX) userCache.delete(userCache.keys().next().value);
  userCache.set(key, id);
  return id;
}

// Set at boot by checkEnforcementReady when TENANCY_ENFORCE is on but the
// DEFAULT backfill has not run — see there.
let enforcementBlocked = false;

/**
 * Run `fn` as the broker `userId` belongs to — for work done on a user's
 * behalf outside that user's own request: copy-trade settlement, referral
 * bonuses and revenue share, plan renewals, or a SUPER_ADMIN acting from the
 * platform's domain. Inside it, per-broker settings are that broker's and
 * (when enforced) every read is that broker's. Already that broker: runs as is.
 */
async function runAsUserTenant(userId, fn) {
  const { runWithTenant, currentContext } = require('../context/tenantContext');
  const tid = await tenantIdForUser(userId);
  const ctx = currentContext();
  if (!tid || (ctx && ctx.tenant && ctx.tenant.id === tid)) return fn();
  const t = await byIdAnyStatus(tid);
  if (!t) return fn();
  return runWithTenant(t, fn);
}

const profileCache = new Map(); // tenantId → { profile, at }

/** A broker's switches: { features: {key: bool}, enabledMarkets: [] } (cached). */
async function brokerProfile(tenantId) {
  const key = String(tenantId);
  const hit = profileCache.get(key);
  if (hit && Date.now() - hit.at < HOST_TTL_MS) return hit.profile;
  const doc = await Tenant.findById(key).select('features enabledMarkets').lean();
  const f = doc && doc.features ? (doc.features instanceof Map ? Object.fromEntries(doc.features) : doc.features) : {};
  const profile = { features: f, enabledMarkets: (doc && doc.enabledMarkets) || [] };
  profileCache.set(key, { profile, at: Date.now() });
  return profile;
}

const _currentBroker = () => require('../context/tenantContext').currentBroker();

/**
 * Is `feature` on for the broker this request belongs to? Always on for the
 * platform itself (DEFAULT), so nothing changes there. Unset = on.
 */
async function featureOnHere(feature) {
  const b = _currentBroker();
  if (!b) return true;
  return (await brokerProfile(b.id)).features[feature] !== false;
}

/**
 * The markets the current broker trades, or null when there is nothing to
 * narrow: the platform itself, or a broker with every market on.
 */
async function enabledMarketsHere() {
  const b = _currentBroker();
  if (!b) return null;
  const m = (await brokerProfile(b.id)).enabledMarkets;
  return m && m.length < Tenant.MARKETS.length ? m : null;
}

/** `fn` wrapped so each call runs as the broker of the user `userOf(...args)` names. */
const forUserTenant = (fn, userOf) => (...args) => runAsUserTenant(userOf(...args), () => fn(...args));

const isEnforcing = () =>
  !enforcementBlocked && String(process.env.TENANCY_ENFORCE || '').toLowerCase() === 'true';

// The collections a user sees first: if any still holds rows with no tenant,
// filtering would hide them from their own users.
// Plan too: a plan hidden from its broker would make auto-renew find none and
// downgrade a paying user. Rates and payment methods: hidden, no one could deposit.
// AccountPlan: hidden, every fee and leverage lookup would fall back.
const READINESS_MODELS = ['User', 'TradingAccount', 'Wallet', 'WalletLedger', 'Order', 'Position', 'Deposit', 'Withdrawal', 'CmsPage', 'CmsNews', 'Plan', 'ExchangeRate', 'PaymentMethod', 'AccountPlan'];

/**
 * Boot guard. Turning TENANCY_ENFORCE on before scripts/migrate-default-tenant
 * --apply would filter every pre-tenancy row out of its owner's view —
 * balances, positions and orders would vanish from the screen. So when a key
 * collection still has a row without a tenantId, enforcement stays OFF and
 * the log says why. Each probe is one indexed lookup ({ tenantId, … } index).
 */
async function checkEnforcementReady() {
  enforcementBlocked = false;
  if (String(process.env.TENANCY_ENFORCE || '').toLowerCase() !== 'true') return { enforcing: false };
  const missing = [];
  for (const name of READINESS_MODELS) {
    if (!mongoose.models[name]) continue;
    // eslint-disable-next-line no-await-in-loop
    const orphan = await mongoose.models[name].collection.findOne({ tenantId: null }, { projection: { _id: 1 } });
    if (orphan) missing.push(name);
  }
  if (missing.length) enforcementBlocked = true;
  return { enforcing: !enforcementBlocked, missing };
}

/**
 * `filter` limited to the site this request works on. Inside a broker the
 * plugin already limits every query; the platform's console (a SUPER_ADMIN
 * with no broker switched to) sees every broker's rows — so a lookup that
 * means "on this site" (promote the user with this email to staff; everyone
 * an announcement reaches) is given the platform's own (DEFAULT) here.
 */
async function onThisSite(filter) {
  if (!isEnforcing()) return filter;
  const { currentTenant } = require('../context/tenantContext');
  if (currentTenant()) return filter;
  const def = await defaultTenant();
  // An ObjectId, not the id string: aggregate $match does not cast.
  return def ? { $and: [filter, { tenantId: new mongoose.Types.ObjectId(def.id) }] } : filter;
}

/**
 * A filter for one tenant's rows, named explicitly (for work that may run
 * outside its context). The platform's include rows from before the tenant
 * backfill (no tenantId). No tenant given → no narrowing.
 */
async function rowsOf(tenantId) {
  if (!tenantId) return {};
  // An ObjectId, not the id string: aggregate $match does not cast.
  const t = mongoose.isValidObjectId(String(tenantId)) ? new mongoose.Types.ObjectId(String(tenantId)) : tenantId;
  const def = await defaultTenant();
  return def && String(def.id) === String(tenantId)
    ? { $or: [{ tenantId: t }, { tenantId: null }] }
    : { tenantId: t };
}

/**
 * A site's public identity, for what leaves the server under its name —
 * emails, the links in them: { name, url, isPlatform }. `tenantId` (the
 * recipient's broker), else the request's; the platform when neither, or for
 * DEFAULT. A broker's url is its first domain; one with no domain yet falls
 * back to the platform's url (its clients cannot sign in there, but a link
 * that resolves beats none).
 */
const PLATFORM_SITE_NAME = 'TradeMaxPro';
const siteCache = new Map(); // tenantId → { site, at }
async function siteFor(tenantId) {
  const platformUrl = require('../utils/publicUrl')();
  const platform = { name: PLATFORM_SITE_NAME, url: platformUrl, isPlatform: true };
  const id = tenantId ? String(tenantId) : require('../context/tenantContext').currentTenantId();
  if (!id) return platform;
  const def = await defaultTenant();
  if (!def || def.id === String(id)) return platform;
  const hit = siteCache.get(String(id));
  if (hit && Date.now() - hit.at < HOST_TTL_MS) return hit.site;
  const t = mongoose.isValidObjectId(String(id)) ? await Tenant.findById(String(id)).select('name domains').lean() : null;
  const site = t
    ? { name: t.name, url: t.domains && t.domains[0] ? `https://${t.domains[0]}` : platformUrl, isPlatform: false }
    : platform;
  siteCache.set(String(id), { site, at: Date.now() });
  return site;
}

/** After a tenant's domains or status change (Phase 2 admin), and in tests. */
function invalidate() {
  defaultCache = null;
  hostCache.clear();
  idCache.clear();
  profileCache.clear();
  siteCache.clear();
  userCache.clear();
}

module.exports = {
  ensureDefaultTenant,
  defaultTenant,
  resolveByHost,
  byId,
  byIdAnyStatus,
  tenantIdForUser,
  runAsUserTenant,
  forUserTenant,
  brokerProfile,
  featureOnHere,
  enabledMarketsHere,
  isEnforcing,
  onThisSite,
  siteFor,
  rowsOf,
  checkEnforcementReady,
  invalidate,
};
