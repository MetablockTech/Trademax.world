/**
 * tenantScope — the tenantId every tenant-owned model carries, and the two
 * jobs that keep it honest.
 *
 * ── STAMPING (always on) ──────────────────────────────────────────────
 * A NEW document without a tenantId gets one, in this order:
 *   1. its owner's tenant — the user named by the first set `owner` field
 *      (userId by default; buyUserId on Trade, followerId on copy trading…).
 *      A user's records belong to that user's broker whoever writes them:
 *      a SUPER_ADMIN approving a deposit from the platform domain must not
 *      file it under DEFAULT;
 *   2. the request's tenant (context/tenantContext) — e.g. a new User
 *      registering on a broker's domain;
 *   3. DEFAULT.
 * Runs in pre('validate'), so create(), save() and insertMany() all stamp.
 * An UPSERT that inserts gets the same answer through $setOnInsert — a
 * wallet a worker or the platform's admin opens for a broker's user belongs
 * to that broker, not to nobody.
 * Raw bulkWrite / collection inserts bypass mongoose middleware — the few
 * that create tenant-owned rows set tenantId themselves (the matching
 * engine's Trade documents). Existing rows are not re-stamped on save; the
 * backfill (scripts/migrate-default-tenant.js) gives them DEFAULT.
 *
 * ── FILTERING (TENANCY_ENFORCE=true only — off in Phase 1) ────────────
 * Inside a tenant's request every find / count / distinct / update /
 * delete / aggregate is limited to that tenant, so a forgotten filter in a
 * controller cannot read across brokers. System work (runAsSystem — workers,
 * migrations, a SUPER_ADMIN's cross-tenant view) is not filtered. A query
 * may opt out with `.setOptions({ tenant: false })` — for the few lookups
 * that must see every tenant, each one reviewed.
 *
 * ── A SITE'S CONFIGURATION (`site: true`) ──────────────────────────────
 * Plans, recommended markets, alerts, CMS, FX rates, payment methods: each
 * broker's own copy of what a site offers. A SUPER_ADMIN on the platform's
 * console with no broker switched to (runAsPlatformConsole) sees every
 * broker's people and money, but these are the platform's own rows — so its
 * Plans page lists the platform's plans, not every broker's mixed together,
 * and "add EURUSD" checks the platform's list, not a broker's. Workers
 * (plain system context) are not affected.
 */
const mongoose = require('mongoose');

const { currentContext } = require('../../context/tenantContext');

const QUERY_HOOKS = [
  'find', 'findOne', 'countDocuments', 'distinct',
  'findOneAndUpdate', 'findOneAndDelete', 'findOneAndReplace',
  'updateOne', 'updateMany', 'replaceOne', 'deleteOne', 'deleteMany',
];
const UPSERT_HOOKS = ['findOneAndUpdate', 'updateOne', 'updateMany'];

// Lazy: tenantService loads the Tenant model, and models load this plugin.
const tenantService = () => require('../../services/tenantService');

const PLATFORM = Symbol('platform');

/** The tenant a read should be limited to (PLATFORM = DEFAULT's), or null for "do not filter". */
function scopeFor(options, site) {
  if (!tenantService().isEnforcing()) return null;
  if (options && options.tenant === false) return null;
  const ctx = currentContext();
  if (!ctx) {
    if (String(process.env.TENANCY_STRICT || '').toLowerCase() === 'true') {
      throw new Error('tenantScope: a tenant-owned model was queried outside any tenant or system context');
    }
    return null;
  }
  if (ctx.system) return site && ctx.console ? PLATFORM : null;
  if (!ctx.tenant) return null;
  return ctx.tenant.id;
}

const platformId = async () => ((await tenantService().defaultTenant()) || {}).id || null;

/** Does this filter already say which tenant (at the top or inside $and)? */
function namesTenant(filter) {
  if (!filter || typeof filter !== 'object') return false;
  if (filter.tenantId !== undefined) return true;
  return Array.isArray(filter.$and) && filter.$and.some(namesTenant);
}

/** A field's plain value in a filter (`x` or `{ $eq: x }`, top level or in $and). */
function fieldIn(filter, field) {
  if (!filter || typeof filter !== 'object') return undefined;
  const v = filter[field];
  if (v !== undefined && v !== null) {
    if (typeof v !== 'object' || v instanceof mongoose.Types.ObjectId) return v;
    if (v.$eq !== undefined) return v.$eq;
  }
  if (Array.isArray(filter.$and)) {
    for (const c of filter.$and) {
      const found = fieldIn(c, field);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/** The tenant a new row belongs to: its owner's, else the context's, else DEFAULT. */
async function tenantForNew(ownerId) {
  if (ownerId) return tenantService().tenantIdForUser(ownerId);
  const ctx = currentContext();
  if (ctx && ctx.tenant) return ctx.tenant.id;
  return platformId();
}

module.exports = function tenantScope(schema, { owner = ['userId'], indexes = [{ createdAt: -1 }], site = false } = {}) {
  // Immutable once saved: an update naming tenantId (an admin form that
  // passes its body straight through) cannot move a row to another broker.
  // Mongoose drops the path from updates; the backfill writes through the
  // driver, so it is unaffected.
  schema.add({ tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', default: undefined, immutable: true } });
  // Every index leads with tenantId, so one broker's reads never scan another's rows.
  for (const fields of indexes) schema.index({ tenantId: 1, ...fields });

  schema.pre('validate', async function stampTenant() {
    if (this.tenantId || !this.isNew) return;
    const id = await tenantForNew(owner.map((f) => this.get(f)).find(Boolean));
    if (id) this.tenantId = id;
  });

  schema.pre(QUERY_HOOKS, function scopeQuery() {
    // AND-ed, never merged: `where({ tenantId })` would REPLACE a tenantId the
    // query already names — Broker A's deleteMany({ tenantId: B }) would
    // become deleteMany({ tenantId: A }) and wipe A's own rows.
    const and = (t) => { if (t) this.setQuery({ $and: [this.getFilter(), { tenantId: t }] }); };
    const t = scopeFor(this.getOptions(), site);
    if (t === PLATFORM) return platformId().then(and);
    return and(t);
  });

  // After scopeQuery: inside a tenant the filter now names it, and MongoDB
  // inserts the upsert with that equality — nothing to add. Elsewhere (a
  // worker, the platform's console) the new row would get no tenant at all.
  schema.pre(UPSERT_HOOKS, async function stampUpsert() {
    if (!this.getOptions().upsert) return;
    const update = this.getUpdate();
    if (!update || Array.isArray(update)) return;
    if (namesTenant(this.getFilter()) || (update.$setOnInsert && update.$setOnInsert.tenantId)) return;
    const filter = this.getFilter();
    const ownerId = owner
      .map((f) => fieldIn(filter, f) ?? (update.$set && update.$set[f]) ?? (update.$setOnInsert && update.$setOnInsert[f]) ?? update[f])
      .find(Boolean);
    const id = await tenantForNew(ownerId);
    if (id) this.setUpdate({ ...update, $setOnInsert: { ...(update.$setOnInsert || {}), tenantId: id } });
  });

  schema.pre('aggregate', function scopeAggregate() {
    const at = (t) => { if (t) this.pipeline().unshift({ $match: { tenantId: new mongoose.Types.ObjectId(t) } }); };
    const t = scopeFor(this.options, site);
    if (t === PLATFORM) return platformId().then(at);
    return at(t);
  });
};

module.exports.QUERY_HOOKS = QUERY_HOOKS;
