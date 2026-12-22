/**
 * The SUPER_ADMIN's Brokers page — create, edit, suspend white-label brokers
 * (tenants) and their owners. Platform authority only (routes/tenants.js).
 *
 * Every read here runs as the platform (runAsSystem), whatever broker the
 * console's switch is pointed at: this page is about all brokers.
 *
 * A broker is created together with its owner — a BROKER_ADMIN login on
 * that broker — whose hierarchy grant is the broker's limits, so what it can
 * hand down to its own admins never exceeds what the SUPER_ADMIN allowed.
 */
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');

const Tenant = require('../models/Tenant');
const User = require('../models/User');
const { AuditLog } = require('../models');
const { ROLES } = require('../config/constants');
const { sendSuccess, asyncHandler, AppError } = require('../utils/errors');
const { validatePasswordStrength } = require('../utils/passwordPolicy');
const tenantService = require('../services/tenantService');
const { runAsSystem } = require('../context/tenantContext');

const { MARKETS, TRADING_MODES, normaliseHost } = Tenant;

const asSystem = (fn) => runAsSystem(fn);

const hexOrBlank = (v, name) => {
  const c = require('../services/brandColors').normaliseColor(v);
  if (c === null) throw new AppError(`${name} must be a hex colour like #1E63E9, or blank`, 400, 'BAD_COLOR');
  return c;
};

const intOrNull = (v, name) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new AppError(`${name} must be a whole number or blank`, 400, 'BAD_LIMIT');
  return n;
};

/** The fields a SUPER_ADMIN may set on a broker, validated. */
function brokerFields(body, { creating }) {
  const out = {};
  if (creating || body.code !== undefined) {
    const code = String(body.code || '').trim().toUpperCase();
    if (!/^[A-Z0-9_]{2,32}$/.test(code)) throw new AppError('Code: 2–32 letters, digits or _', 400, 'BAD_CODE');
    if (code === 'DEFAULT') throw new AppError('DEFAULT is the platform itself', 400, 'BAD_CODE');
    out.code = code;
  }
  if (creating || body.name !== undefined) {
    const name = String(body.name || '').trim();
    if (!name || name.length > 80) throw new AppError('Name is required (80 characters at most)', 400, 'BAD_NAME');
    out.name = name;
  }
  if (body.domains !== undefined) {
    const list = (Array.isArray(body.domains) ? body.domains : String(body.domains).split(','))
      .map(normaliseHost).filter(Boolean);
    for (const d of list) {
      if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(d)) {
        throw new AppError(`Not a domain: ${d}`, 400, 'BAD_DOMAIN');
      }
    }
    out.domains = list;
  }
  if (body.support !== undefined) {
    out.support = {
      email: String(body.support?.email || '').trim().toLowerCase(),
      phone: String(body.support?.phone || '').trim(),
    };
  }
  if (body.branding !== undefined) {
    const b = body.branding || {};
    out.branding = {
      logoUrl: String(b.logoUrl || '').trim(),
      faviconUrl: String(b.faviconUrl || '').trim(),
      // '#RRGGBB' or '' — the fallback for a broker's Footer Settings colours (services/brandColors).
      primaryColor: hexOrBlank(b.primaryColor, 'Primary colour'),
      secondaryColor: hexOrBlank(b.secondaryColor, 'Accent colour'),
    };
  }
  if (body.tradingMode !== undefined) {
    if (!TRADING_MODES.includes(body.tradingMode)) throw new AppError(`Trading mode: ${TRADING_MODES.join(' / ')}`, 400, 'BAD_MODE');
    out.tradingMode = body.tradingMode;
  }
  if (body.enabledMarkets !== undefined) {
    const list = [...new Set((body.enabledMarkets || []).map((m) => String(m).toUpperCase()))];
    const bad = list.filter((m) => !MARKETS.includes(m));
    if (bad.length) throw new AppError(`Unknown market: ${bad.join(', ')}`, 400, 'BAD_MARKET');
    out.enabledMarkets = list;
  }
  if (body.features !== undefined) {
    const f = {};
    for (const [k, v] of Object.entries(body.features || {})) {
      if (/^[a-zA-Z][a-zA-Z0-9]{0,31}$/.test(k)) f[k] = v === true;
    }
    out.features = f;
  }
  if (body.limits !== undefined) {
    out.limits = {
      maxAdmins: intOrNull(body.limits?.maxAdmins, 'Max admins'),
      maxManagers: intOrNull(body.limits?.maxManagers, 'Max managers'),
      maxUsers: intOrNull(body.limits?.maxUsers, 'Max users'),
    };
  }
  return out;
}

const audit = (req, action, tenant, metadata = {}) => AuditLog.create({
  actorId: req.user._id,
  actorRole: req.user.role,
  action,
  targetType: 'TENANT',
  targetId: String(tenant._id),
  metadata: { code: tenant.code, ...metadata },
  ip: req.ip,
  userAgent: req.get('user-agent'),
}).catch(() => {});

/** Users, staff and the owner, per broker — one aggregation, not one per row. */
async function statsByTenant(ids) {
  const rows = await User.aggregate([
    { $match: { tenantId: { $in: ids } } },
    { $group: { _id: { t: '$tenantId', r: '$role' }, n: { $sum: 1 } } },
  ]);
  const out = new Map();
  for (const r of rows) {
    const key = String(r._id.t);
    const s = out.get(key) || { users: 0, admins: 0, managers: 0 };
    if (r._id.r === ROLES.USER) s.users += r.n;
    else if (r._id.r === ROLES.ADMIN) s.admins += r.n;
    else if (r._id.r === ROLES.MANAGER) s.managers += r.n;
    out.set(key, s);
  }
  return out;
}

const shape = (t, stats, owner) => ({
  _id: t._id,
  code: t.code,
  name: t.name,
  status: t.status,
  isDefault: !!t.isDefault,
  domains: t.domains || [],
  support: t.support || {},
  branding: t.branding || {},
  tradingMode: t.tradingMode,
  // The mode its orders actually route by (Phase 5: the broker's own
  // routingMode setting) — Tenant.tradingMode is not read by the router.
  routingMode: t.routingMode || null,
  enabledMarkets: t.enabledMarkets || [],
  features: t.features || {},
  limits: t.limits || {},
  owner: owner ? { _id: owner._id, email: owner.email, firstName: owner.firstName, lastName: owner.lastName } : null,
  stats: stats || { users: 0, admins: 0, managers: 0 },
  createdAt: t.createdAt,
});

/** Each broker's live execution mode, from its own settings. */
async function withRoutingMode(tenants) {
  const systemSettings = require('../services/systemSettings.service');
  await Promise.all(tenants.map(async (t) => {
    t.routingMode = await systemSettings.getSetting('routingMode', { tenantId: String(t._id) });
  }));
}

// GET /api/admin/tenants
const list = asyncHandler(async (req, res) => asSystem(async () => {
  const tenants = await Tenant.find({}).sort({ isDefault: -1, createdAt: 1 }).lean();
  const stats = await statsByTenant(tenants.map((t) => t._id));
  const owners = await User.find({ _id: { $in: tenants.map((t) => t.ownerUserId).filter(Boolean) } })
    .select('email firstName lastName').lean();
  const ownerById = new Map(owners.map((o) => [String(o._id), o]));
  await withRoutingMode(tenants);
  sendSuccess(res, tenants.map((t) => shape(t, stats.get(String(t._id)), ownerById.get(String(t.ownerUserId)))));
}));

// GET /api/admin/tenants/:id
const get = asyncHandler(async (req, res) => asSystem(async () => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new AppError('Broker not found', 404);
  const t = await Tenant.findById(req.params.id).lean();
  if (!t) throw new AppError('Broker not found', 404);
  const stats = await statsByTenant([t._id]);
  const owner = t.ownerUserId ? await User.findById(t.ownerUserId).select('email firstName lastName').lean() : null;
  await withRoutingMode([t]);
  sendSuccess(res, shape(t, stats.get(String(t._id)), owner));
}));

// POST /api/admin/tenants  { …broker fields, owner: { email, password, firstName, lastName } }
const create = asyncHandler(async (req, res) => asSystem(async () => {
  // Isolation between brokers IS enforcement: without it every query reads
  // across brokers. So no broker exists before TENANCY_ENFORCE is on (after
  // the DEFAULT backfill — docs/MULTI-TENANT.md).
  if (!tenantService.isEnforcing()) {
    throw new AppError('Turn on tenant enforcement (TENANCY_ENFORCE, after the migration) before creating brokers.', 409, 'TENANCY_NOT_ENFORCED');
  }
  const fields = brokerFields(req.body, { creating: true });
  const o = req.body.owner || {};
  const email = String(o.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AppError("The owner's email is required", 400, 'BAD_EMAIL');
  const pwErr = validatePasswordStrength(String(o.password || ''));
  if (pwErr) throw new AppError(pwErr, 400, 'WEAK_PASSWORD');

  if (await Tenant.exists({ code: fields.code })) throw new AppError('A broker with this code already exists', 409, 'DUPLICATE_CODE');
  if (fields.domains?.length && await Tenant.exists({ domains: { $in: fields.domains } })) {
    throw new AppError('One of these domains already belongs to a broker', 409, 'DUPLICATE_DOMAIN');
  }

  const tenant = await Tenant.create({ ...fields, status: 'ACTIVE', isDefault: false });
  let owner;
  try {
    owner = await User.create({
      tenantId: tenant._id,
      email,
      passwordHash: await bcrypt.hash(String(o.password), 12),
      firstName: String(o.firstName || '').trim(),
      lastName: String(o.lastName || '').trim(),
      role: ROLES.BROKER_ADMIN,
      isEmailVerified: true,
      // What the owner may hand down to its admins and managers.
      hierarchyLimits: {
        maxManagers: fields.limits?.maxManagers ?? null,
        maxUsers: fields.limits?.maxUsers ?? null,
      },
    });
  } catch (e) {
    await Tenant.deleteOne({ _id: tenant._id }); // no broker without its owner
    throw e;
  }
  tenant.ownerUserId = owner._id;
  await tenant.save();
  tenantService.invalidate();
  // Its own plans and recommended markets. Not fatal: the next boot gives a
  // broker its missing plans, and its admin can add markets by hand.
  let seeded = null;
  try { seeded = await require('../services/tenantCatalogue').seedNewBroker(tenant); } catch (e) {
    console.warn(`[tenants] ${tenant.code}: starting catalogue not copied — ${e.message}`);
  }
  await audit(req, 'TENANT_CREATED', tenant, { domains: tenant.domains, owner: email, seeded });
  sendSuccess(res, shape(tenant.toObject(), null, owner), 201);
}));

// PUT /api/admin/tenants/:id
const update = asyncHandler(async (req, res) => asSystem(async () => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new AppError('Broker not found', 404);
  const t = await Tenant.findById(req.params.id);
  if (!t) throw new AppError('Broker not found', 404);
  const fields = brokerFields(req.body, { creating: false });
  if (t.isDefault) delete fields.code; // the platform's code is fixed
  if (fields.domains?.length && await Tenant.exists({ _id: { $ne: t._id }, domains: { $in: fields.domains } })) {
    throw new AppError('One of these domains already belongs to a broker', 409, 'DUPLICATE_DOMAIN');
  }
  t.set(fields);
  await t.save();
  if (fields.limits && t.ownerUserId) {
    await User.updateOne(
      { _id: t.ownerUserId },
      { $set: { 'hierarchyLimits.maxManagers': fields.limits.maxManagers, 'hierarchyLimits.maxUsers': fields.limits.maxUsers } }
    );
  }
  tenantService.invalidate();
  await audit(req, 'TENANT_UPDATED', t, { fields: Object.keys(fields) });
  const stats = await statsByTenant([t._id]);
  sendSuccess(res, shape(t.toObject(), stats.get(String(t._id))));
}));

// POST /api/admin/tenants/:id/status  { status: 'ACTIVE' | 'SUSPENDED' }
const setStatus = asyncHandler(async (req, res) => asSystem(async () => {
  const status = String(req.body.status || '').toUpperCase();
  if (!['ACTIVE', 'SUSPENDED'].includes(status)) throw new AppError('status: ACTIVE or SUSPENDED', 400);
  if (!mongoose.isValidObjectId(req.params.id)) throw new AppError('Broker not found', 404);
  const t = await Tenant.findById(req.params.id);
  if (!t) throw new AppError('Broker not found', 404);
  if (t.isDefault && status === 'SUSPENDED') throw new AppError('The platform itself cannot be suspended', 400, 'DEFAULT_TENANT');
  t.status = status;
  await t.save();
  tenantService.invalidate();
  await audit(req, status === 'SUSPENDED' ? 'TENANT_SUSPENDED' : 'TENANT_ACTIVATED', t);
  sendSuccess(res, { _id: t._id, status: t.status });
}));

/**
 * GET /api/admin/tenants/:id/domain-status — is each of the broker's domains
 * live? For the SUPER_ADMIN setting one up (add-broker-domain.sh on the host):
 *   dns    the A records, and whether they point at this platform (the same
 *          addresses CLIENT_URL's host resolves to)
 *   https  whether https://<domain>/api/tenant/config answers — and answers
 *          as THIS broker (nginx passing Host through, the domain listed here)
 * Only the broker's own listed domains are ever fetched.
 */
const dnsp = require('dns').promises;
async function probe(domain, tenantId) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 6000);
  try {
    const r = await fetch(`https://${domain}/api/tenant/config`, { signal: ctl.signal, redirect: 'manual' });
    const j = await r.json().catch(() => null);
    return {
      ok: r.ok,
      servesThisBroker: !!(j && j.data && j.data.id === String(tenantId)),
      error: r.ok ? null : `HTTP ${r.status}`,
    };
  } catch (e) {
    const code = e.cause && e.cause.code;
    return { ok: false, servesThisBroker: false, error: e.name === 'AbortError' ? 'timed out' : (code || e.message) };
  } finally {
    clearTimeout(timer);
  }
}

const domainStatus = asyncHandler(async (req, res) => asSystem(async () => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new AppError('Broker not found', 404);
  const t = await Tenant.findById(req.params.id).select('domains').lean();
  if (!t) throw new AppError('Broker not found', 404);
  let platformHost = null;
  // Only a configured public URL (not publicUrl()'s localhost fallback) says where the platform is.
  try { platformHost = new URL(process.env.PUBLIC_URL || process.env.CLIENT_URL || '').hostname; } catch (_) { /* unset */ }
  const platformIps = platformHost ? await dnsp.resolve4(platformHost).catch(() => []) : [];
  const domains = await Promise.all((t.domains || []).map(async (domain) => {
    const ips = await dnsp.resolve4(domain).catch(() => []);
    return {
      domain,
      dns: { ips, pointsHere: platformIps.length ? ips.some((ip) => platformIps.includes(ip)) : null },
      https: ips.length ? await probe(domain, t._id) : { ok: false, servesThisBroker: false, error: 'no DNS record' },
    };
  }));
  sendSuccess(res, { platformHost, platformIps, domains });
}));

module.exports = { list, get, create, update, setStatus, domainStatus, brokerFields };
