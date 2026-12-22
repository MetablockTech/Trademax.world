const { verifyAccessToken } = require('../utils/jwt');
const { AppError } = require('../utils/errors');
const User = require('../models/User');
const { ROLES } = require('../config/constants');
const { isTopAdmin } = require('../utils/roles');
const tenantService = require('../services/tenantService');
const { runWithTenant, runAsPlatformConsole } = require('../context/tenantContext');
const { brokerAdminMayCall } = require('../config/brokerAdminAccess');
const algoTokens = require('../utils/algoRoomTokens');

/**
 * Run the rest of the request as the right broker (TENANCY_ENFORCE only).
 *
 *   SUPER_ADMIN   on the platform's own domain only, and runs as the
 *                 platform (DEFAULT): its users, money and orders. A
 *                 white-label's are seen by its own staff on its own domain.
 *                 Changes to what every broker shares — the routes a broker
 *                 may not call (instrument catalogue, data feeds, corporate
 *                 actions…) — still run as system, so they reach every
 *                 broker's clients. The Brokers page reads as system itself.
 *   anyone else   must be on their own broker's domain — a broker's user on
 *                 another broker's site (or the platform's) is refused — and
 *                 runs as their broker, so every read is theirs alone.
 *
 * With enforcement off (Phase 1) the request keeps resolveTenant's context
 * and nothing changes.
 */
/** Does this account belong to a white-label broker (not the platform)? */
async function isBrokerUser(user) {
  if (!user.tenantId) return false;
  const def = await tenantService.defaultTenant();
  return !!def && String(user.tenantId) !== def.id;
}

async function enterTenant(req, user, next) {
  if (!tenantService.isEnforcing()) return next();
  const def = await tenantService.defaultTenant();
  const host = req.tenant || def;

  if (user.role === ROLES.SUPER_ADMIN) {
    if (host && !host.isDefault) {
      throw new AppError('Sign in on the platform domain.', 401, 'WRONG_BROKER');
    }
    // A shared-platform change: e.g. switching B-book off on an instrument
    // closes every broker's B-book positions on it, not only the platform's.
    const reads = ['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    if (!reads && !brokerAdminMayCall(req.method, req.originalUrl)) {
      return runAsPlatformConsole(() => next());
    }
    // Everything else is the platform's own broker. (No X-Tenant-Id switch:
    // the Super Admin does not look into a white-label's books.)
    req.tenant = def;
    return runWithTenant(def, () => next());
  }

  const own = user.tenantId ? String(user.tenantId) : def && def.id;
  if (host && own !== host.id) {
    throw new AppError('This account belongs to a different broker.', 401, 'WRONG_BROKER');
  }
  const t = (await tenantService.byId(own)) || host;
  req.tenant = t;
  return runWithTenant(t, () => next());
}

/**
 * Desk-issued credentials (User.mustChangePassword): a client whose account
 * was opened — or whose password was reset — by a Manager / Admin must choose
 * their own password first. Until then only these calls are served; every
 * other authenticated call answers 403 PASSWORD_CHANGE_REQUIRED. (Refresh is
 * not authenticated by this middleware, so it keeps working regardless.)
 *
 * Role-agnostic: whoever carries the flag is held to it. Only clients (USER)
 * are ever flagged today — see services/clientProvision.service.
 */
const PASSWORD_CHANGE_ALLOWED = new Set([
  'GET /api/auth/me',
  'POST /api/auth/change-password',
  'POST /api/auth/logout',
  'POST /api/auth/refresh',
]);
function passwordChangeAllowed(req) {
  const path = String(req.originalUrl || req.url || '').split('?')[0].replace(/\/+$/, '');
  const method = req.method === 'HEAD' ? 'GET' : req.method;
  return PASSWORD_CHANGE_ALLOWED.has(`${method} ${path}`);
}

const authenticate = async (req, res, next) => {
  try {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      throw new AppError('Missing access token', 401, 'UNAUTHENTICATED');
    }
    const token = header.split(' ')[1];
    const payload = verifyAccessToken(token);

    // Looked up across brokers on purpose: whose broker the account is, and
    // whether this domain may serve it, is decided explicitly in enterTenant.
    const user = await User.findById(payload.sub).setOptions({ tenant: false }).lean();
    if (!user || !user.isActive) {
      throw new AppError('User not found or inactive', 401, 'UNAUTHENTICATED');
    }
    // Manager Access Control master switch — a disabled manager can't use the
    // app at all (login is blocked + existing tokens stop working instantly).
    if (user.role === ROLES.MANAGER && user.managerAccessEnabled === false) {
      throw new AppError('Manager access has been disabled. Contact your administrator.', 403, 'MANAGER_DISABLED');
    }
    req.user = user;
    req.userId = user._id;

    if (user.mustChangePassword === true && !passwordChangeAllowed(req)) {
      throw new AppError('Set a new password to continue.', 403, 'PASSWORD_CHANGE_REQUIRED');
    }

    // ── Algorooms access token (scope: 'algo') ─────────────────────────
    // Long-lived, so the AlgoLink it names is checked on every request —
    // revoking the link kills the token at once — and it is confined to the
    // trading, instruments, fx and algo routes (utils/algoRoomTokens).
    // Order placement additionally pins it to the linked account.
    if (algoTokens.isAlgoPayload(payload)) {
      const algoRoom = require('../services/algoRoom.service');
      const link = await algoRoom.resolveLink(payload.linkId, payload.jti);
      if (!link) {
        throw new AppError(
          'Algorooms access was revoked or has expired. Open Algorooms from the Trade page again.',
          401,
          'ALGO_LINK_REVOKED'
        );
      }
      if (!algoTokens.algoPathAllowed(req.originalUrl)) {
        throw new AppError('This endpoint is not available to Algorooms access tokens.', 403, 'ALGO_SCOPE');
      }
      req.algo = { linkId: String(link._id), accountId: String(link.accountId), expiresAt: link.expiresAt };
    }

    // ── "View As User" tokens: refused ─────────────────────────────────
    // The admin console's read-only "View As User" opened the web trading
    // client as the user. Both were removed on 2026-11-26 (trading is in the
    // mobile app), and nothing mints these tokens any more — but one minted
    // before that stays signed and unexpired for up to an hour. Without the
    // read-only guard it used to pass, it would act as the user with full
    // write access, so it is refused outright.
    if (payload.isImpersonation) {
      throw new AppError('This "View As User" session has ended.', 401, 'IMPERSONATION_REMOVED');
    }

    // A broker's owner reaches only its broker's own modules — never the
    // settings and data every broker shares (config/brokerAdminAccess, fail
    // closed). Its ADMIN-role staff are held to the same list: they pass
    // requireAdmin like the platform's admins, and without this they could
    // edit the shared instrument catalogue or create a corporate action that
    // moves money in every broker's wallets. A broker's staff never reach
    // more than its owner.
    const brokerStaff = user.role === ROLES.BROKER_ADMIN
      || (user.role === ROLES.ADMIN && await isBrokerUser(user));
    if (brokerStaff && !brokerAdminMayCall(req.method, req.originalUrl)) {
      throw new AppError('This module is not available to broker accounts.', 403, 'BROKER_ADMIN_FORBIDDEN');
    }

    return await enterTenant(req, user, next);
  } catch (err) {
    if (err.name === 'TokenExpiredError') return next(new AppError('Token expired', 401, 'TOKEN_EXPIRED'));
    if (err.name === 'JsonWebTokenError') return next(new AppError('Invalid token', 401, 'INVALID_TOKEN'));
    next(err);
  }
};

// A BROKER_ADMIN stands where a SUPER_ADMIN does — on the routes
// config/brokerAdminAccess opens to it (checked in authenticate).
const roleAllowed = (role, roles) =>
  roles.includes(role) || (role === ROLES.BROKER_ADMIN && roles.includes(ROLES.SUPER_ADMIN));

const requireRole = (...roles) => (req, res, next) => {
  if (!req.user || !roleAllowed(req.user.role, roles)) {
    return next(new AppError('Insufficient permissions', 403, 'FORBIDDEN'));
  }
  next();
};

// requireAdmin is the role gate + a 2FA-enabled check.
//
// Default behavior:
//   - Production (NODE_ENV=production): 2FA REQUIRED unless explicitly disabled
//     via ADMIN_REQUIRE_2FA=false.
//   - Dev / staging: 2FA NOT required unless explicitly enabled via
//     ADMIN_REQUIRE_2FA=true.
//
// This avoids a "fresh dev environment locks me out" footgun while keeping
// the production posture strict-by-default. Production deploys MUST verify
// admin users have 2FA enabled before relying on this gate.
const _adminRole = requireRole(ROLES.ADMIN, ROLES.SUPER_ADMIN);
const requireAdmin = (req, res, next) => {
  _adminRole(req, res, (err) => {
    if (err) return next(err);
    const envFlag = process.env.ADMIN_REQUIRE_2FA;
    const isProd = (process.env.NODE_ENV || 'development') === 'production';
    const require2fa = envFlag != null
      ? envFlag.toLowerCase() === 'true'
      : isProd; // default: on in prod, off in dev
    if (require2fa && req.user && req.user.twoFactorEnabled !== true) {
      return next(new AppError(
        '2FA must be enabled on this admin account. Enable it in Profile → Security before continuing.',
        403,
        'ADMIN_2FA_REQUIRED'
      ));
    }
    next();
  });
};

// ─── Hierarchy RBAC (additive — does NOT touch requireAdmin) ──────────
// allowRoles / allowPermission gate the new /api/admin/hierarchy routes.
// SUPER_ADMIN always bypasses. No 2FA enforcement here (managers must
// stay usable); the legacy requireAdmin keeps its strict 2FA gate.
const allowRoles = (...roles) => (req, res, next) => {
  if (!req.user) return next(new AppError('Insufficient permissions', 403, 'FORBIDDEN'));
  if (isTopAdmin(req.user)) return next();
  if (!roles.includes(req.user.role)) {
    return next(new AppError('Insufficient permissions', 403, 'FORBIDDEN'));
  }
  next();
};

const allowPermission = (perm) => (req, res, next) => {
  const { hasPermission } = require('../config/hierarchy');
  if (req.user && hasPermission(req.user.role, perm)) return next();
  next(new AppError('Insufficient permissions', 403, 'FORBIDDEN'));
};

// Manager Access Control — gate a route by a per-manager module permission.
// SUPER_ADMIN / ADMIN bypass; a MANAGER must have the permission toggled ON.
const requireManagerPermission = (key) => (req, res, next) => {
  const role = req.user && req.user.role;
  if (isTopAdmin(req.user) || role === ROLES.ADMIN) return next();
  if (role === ROLES.MANAGER) {
    const { effectivePermissions } = require('../config/managerPermissions');
    if (effectivePermissions(req.user.managerPermissions)[key]) return next();
    return next(new AppError('This module is disabled for your account', 403, 'PERMISSION_DENIED'));
  }
  next(new AppError('Insufficient permissions', 403, 'FORBIDDEN'));
};

// Feature flag gate — when ENABLE_HIERARCHY=false, hierarchy routes behave
// as if they don't exist (404), so the rest of the platform is untouched.
const requireHierarchy = (req, res, next) => {
  const { FEATURE_ENABLED } = require('../config/hierarchy');
  if (!FEATURE_ENABLED) return next(new AppError('Not found', 404, 'NOT_FOUND'));
  next();
};

// Optional authentication — for PUBLIC endpoints that behave differently when
// a user happens to be signed in (e.g. CMS pages with AUTH-only visibility).
// Decodes the token if present; never throws — anonymous requests continue.
const optionalAuthenticate = async (req, res, next) => {
  try {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) return next();
    const payload = verifyAccessToken(header.split(' ')[1]);
    const user = await User.findById(payload.sub).lean();
    if (user && user.isActive) { req.user = user; req.userId = user._id; }
  } catch (_) { /* ignore — treat as anonymous */ }
  next();
};

module.exports = { authenticate, optionalAuthenticate, requireRole, requireAdmin, allowRoles, allowPermission, requireManagerPermission, requireHierarchy, passwordChangeAllowed };
