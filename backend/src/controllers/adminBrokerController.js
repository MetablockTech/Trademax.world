/**
 * Admin → Broker Access. Decides WHO gets the Broker Terminal.
 *
 * Two layers (see services/broker/brokerAccess.service):
 *   a platform default, and a per-user override that can be cleared back to
 *   "inherit". That is what lets one screen serve both policies — on by default
 *   with a few blocked, or off by default with a pilot group allowed — without
 *   writing a row for every user.
 */
const brokerAccess = require('../services/broker/brokerAccess.service');
const User = require('../models/User');
const registry = require('../brokers/registry');
const { AuditLog } = require('../models/index');
const { ROLES } = require('../config/constants');
const { sendSuccess, asyncHandler, AppError } = require('../utils/errors');

// Clients, as opposed to staff — these are the accounts the Broker Terminal is
// for, and the only ones this screen lists.
const CLIENT_ROLES = [ROLES.USER, ROLES.AFFILIATE];

// An ADMIN only ever sees and edits their own subtree; SUPER_ADMIN sees all.
const _scope = (req) => (req.user.role === ROLES.ADMIN ? { adminId: req.user._id } : {});
const _rx = (s) => new RegExp(String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');

/** GET /api/admin/brokers/access — the default + how many users override it. */
const access = asyncHandler(async (req, res) => {
  const scope = _scope(req);
  const [dflt, allowed, blocked, total] = await Promise.all([
    brokerAccess.defaultAccess(),
    User.countDocuments({ ...scope, brokerAccess: true }),
    User.countDocuments({ ...scope, brokerAccess: false }),
    User.countDocuments({ ...scope, role: { $in: CLIENT_ROLES } }),
  ]);
  sendSuccess(res, { default: dflt, overrides: { allowed, blocked }, clients: total });
});

/** PUT /api/admin/brokers/access  { default: boolean } */
const setAccessDefault = asyncHandler(async (req, res) => {
  const value = req.body ? req.body.default : undefined;
  if (typeof value !== 'boolean') {
    throw new AppError('`default` must be true or false.', 400, 'VALIDATION_ERROR');
  }
  // The default moves every user who has NO override — which is most of them —
  // so the count goes back with the response for the UI to report honestly.
  await brokerAccess.setDefault(value, req.userId);
  const affected = await User.countDocuments({
    ..._scope(req),
    role: { $in: CLIENT_ROLES },
    $or: [{ brokerAccess: null }, { brokerAccess: { $exists: false } }],
  });

  await AuditLog.create({
    actorId: req.userId,
    actorRole: req.user.role,
    action: value ? 'BROKER_ACCESS_DEFAULT_ON' : 'BROKER_ACCESS_DEFAULT_OFF',
    targetType: 'SETTING',
    targetId: brokerAccess.KEY,
    metadata: { default: value, inheritingUsers: affected },
    ip: req.ip,
    userAgent: req.headers['user-agent'],
  });

  sendSuccess(res, { default: value, inheritingUsers: affected });
});

/**
 * GET /api/admin/brokers/access/users?search=&status=&page=&limit=
 * status: all | allowed | blocked | inherit  (by OVERRIDE, not effective)
 */
const accessUsers = asyncHandler(async (req, res) => {
  const { search, status = 'all' } = req.query;
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));

  const match = { ..._scope(req), role: { $in: CLIENT_ROLES } };
  if (search) {
    match.$or = [
      { email: _rx(search) }, { firstName: _rx(search) },
      { lastName: _rx(search) }, { userUid: _rx(search) },
    ];
  }
  if (status === 'allowed') match.brokerAccess = true;
  else if (status === 'blocked') match.brokerAccess = false;
  else if (status === 'inherit') match.brokerAccess = null;

  const [rows, total, dflt] = await Promise.all([
    User.find(match)
      .select('userUid email firstName lastName role isActive brokerAccess brokerAllowlist')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    User.countDocuments(match),
    brokerAccess.defaultAccess(),
  ]);

  sendSuccess(res, {
    users: rows.map((u) => ({
      id: String(u._id),
      userUid: u.userUid || null,
      name: [u.firstName, u.lastName].filter(Boolean).join(' ') || null,
      email: u.email,
      role: u.role,
      isActive: u.isActive,
      // null = inheriting; the UI shows both the override and the effective
      // answer so "why is this user blocked?" needs no second screen.
      brokerAccess: typeof u.brokerAccess === 'boolean' ? u.brokerAccess : null,
      effective: brokerAccess.resolve(u.brokerAccess, dflt),
      // [] means every broker — the UI shows that as "All brokers" rather than
      // an empty selection, which would read as "none".
      brokerAllowlist: brokerAccess.normalizeAllowlist(u.brokerAllowlist),
    })),
    total,
    page,
    limit,
    default: dflt,
  });
});

/**
 * PUT /api/admin/brokers/access/users/:id   { access: true | false | null }
 * null clears the override and puts the user back on the platform default.
 */
const setUserAccess = asyncHandler(async (req, res) => {
  const value = req.body ? req.body.access : undefined;
  if (!(value === true || value === false || value === null)) {
    throw new AppError('`access` must be true, false, or null (inherit).', 400, 'VALIDATION_ERROR');
  }

  const user = await User.findOne({ _id: req.params.id, ..._scope(req) })
    .select('userUid email firstName lastName brokerAccess');
  if (!user) throw new AppError('User not found.', 404, 'NOT_FOUND');

  user.brokerAccess = value;
  await user.save();

  await AuditLog.create({
    actorId: req.userId,
    actorRole: req.user.role,
    action: 'BROKER_ACCESS_SET',
    targetType: 'USER',
    targetId: String(user._id),
    metadata: { access: value, email: user.email },
    ip: req.ip,
    userAgent: req.headers['user-agent'],
  });

  sendSuccess(res, {
    id: String(user._id),
    brokerAccess: value,
    effective: await brokerAccess.resolveAsync(value),
  });
});

/**
 * GET /api/admin/brokers/catalogue
 * Every registered broker, grouped-ready, so the allow-list picker doesn't
 * hard-code a broker list that would drift from the registry.
 */
const catalogue = asyncHandler(async (req, res) => {
  sendSuccess(res, {
    brokers: registry.list().map((b) => ({ code: b.code, name: b.name, markets: b.markets })),
  });
});

/**
 * PUT /api/admin/brokers/access/users/:id/brokers   { codes: string[] }
 *
 * An EMPTY array clears the restriction (every broker). Sending every code
 * would look the same today but would freeze the client out of any broker
 * added later, so the two are deliberately not equivalent.
 */
const setUserBrokers = asyncHandler(async (req, res) => {
  const { codes } = req.body || {};
  if (!Array.isArray(codes)) {
    throw new AppError('`codes` must be an array (empty = all brokers).', 400, 'VALIDATION_ERROR');
  }

  const wanted = brokerAccess.normalizeAllowlist(codes);
  const unknown = wanted.filter((c) => !registry.has(c));
  if (unknown.length) {
    throw new AppError(`Unknown broker(s): ${unknown.join(', ')}.`, 404, 'UNKNOWN_BROKER');
  }
  // Every registered broker selected is the same as no restriction — store it
  // as "no restriction" so a broker added tomorrow is included automatically.
  const list = wanted.length === registry.codes().length ? [] : wanted;

  const user = await User.findOne({ _id: req.params.id, ..._scope(req) }).select('email brokerAllowlist');
  if (!user) throw new AppError('User not found.', 404, 'NOT_FOUND');

  user.brokerAllowlist = list;
  await user.save();

  await AuditLog.create({
    actorId: req.userId,
    actorRole: req.user.role,
    action: list.length ? 'BROKER_ALLOWLIST_SET' : 'BROKER_ALLOWLIST_CLEARED',
    targetType: 'USER',
    targetId: String(user._id),
    metadata: { codes: list, email: user.email },
    ip: req.ip,
    userAgent: req.headers['user-agent'],
  });

  sendSuccess(res, { id: String(user._id), brokerAllowlist: list });
});

module.exports = { access, setAccessDefault, accessUsers, setUserAccess, catalogue, setUserBrokers };
