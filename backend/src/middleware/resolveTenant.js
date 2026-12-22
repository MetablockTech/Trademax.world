/**
 * Which broker this request is for — from the Host it came in on.
 *
 * Sets `req.tenant` ({ id, code, isDefault }) and runs the rest of the
 * request inside that tenant's context (context/tenantContext), so every
 * model write below stamps it and — once TENANCY_ENFORCE is on — every read
 * is limited to it. A host no tenant claims (the platform's own domain, an
 * IP, localhost) is DEFAULT, so nothing changes for the platform's users.
 *
 * `trust proxy` is set in server.js, so behind nginx `req.hostname` is the
 * domain the visitor typed. If tenant lookup fails the request carries on
 * without a tenant rather than failing every API call: stamping then falls
 * back to the owner's tenant or DEFAULT.
 */
const tenantService = require('../services/tenantService');
const { runWithTenant } = require('../context/tenantContext');
const logger = require('../utils/logger');

module.exports = async function resolveTenant(req, res, next) {
  let tenant = null;
  try {
    tenant = await tenantService.resolveByHost(req.hostname);
  } catch (err) {
    // With brokers isolated, a request we cannot place must not run unscoped
    // (every query of a public route would read across brokers).
    if (tenantService.isEnforcing()) {
      logger.error('resolveTenant: lookup failed — refusing the request', { err: err.message });
      return res.status(503).json({ success: false, error: { message: 'Service temporarily unavailable', code: 'TENANT_UNAVAILABLE' } });
    }
    logger.warn('resolveTenant: lookup failed — continuing without a tenant', { err: err.message });
  }
  req.tenant = tenant;
  if (!tenant) return next();
  return runWithTenant(tenant, () => next());
};
