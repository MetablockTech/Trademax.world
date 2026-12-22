/**
 * Which tenant the current piece of work belongs to — carried through every
 * await of a request (or a job) without passing it by hand.
 *
 *   runWithTenant(tenant, fn)   a request on a tenant's domain (resolveTenant)
 *   runAsSystem(fn)             the platform itself: background workers,
 *                               migrations, a SUPER_ADMIN reading across
 *                               tenants. Never filtered by tenant.
 *   runAsPlatformConsole(fn)    a SUPER_ADMIN on the platform's console with
 *                               no broker switched to: system, except that a
 *                               site's configuration (tenantScope `site`
 *                               models — plans, CMS, FX…) is the platform's.
 *
 * Outside both (a timer, a socket callback that was never wrapped) there is
 * no context at all; models/plugins/tenantScope treats that like system work
 * when stamping, and — once enforcement is on — refuses to guess when reading.
 *
 * `tenant` is the plain { id, code, isDefault } tenantService hands out, never
 * a mongoose document.
 */
const { AsyncLocalStorage } = require('async_hooks');

const als = new AsyncLocalStorage();

// A mongoose Query or Aggregate is lazy: handed back un-run from `fn` (as in
// `runWithTenant(t, () => Plan.findOne(q))`), it would run when awaited —
// after this context has ended, unscoped. So it is started in here.
const started = (r) => (r && typeof r.exec === 'function' && typeof r.then === 'function' ? r.exec() : r);
const run = (store, fn) => als.run(store, () => started(fn()));

const runWithTenant = (tenant, fn) => run({ tenant: tenant || null, system: false }, fn);
const runAsSystem = (fn) => run({ tenant: null, system: true }, fn);
const runAsPlatformConsole = (fn) => run({ tenant: null, system: true, console: true }, fn);

const currentContext = () => als.getStore() || null;
const currentTenant = () => (als.getStore() || {}).tenant || null;
const currentTenantId = () => {
  const t = currentTenant();
  return t ? t.id : null;
};
const isSystem = () => !!(als.getStore() || {}).system;

/** The current tenant when it is a white-label broker — null for the platform (DEFAULT) or none. */
const currentBroker = () => {
  const t = currentTenant();
  return t && !t.isDefault ? t : null;
};

module.exports = { runWithTenant, runAsSystem, runAsPlatformConsole, currentContext, currentTenant, currentTenantId, currentBroker, isSystem };
