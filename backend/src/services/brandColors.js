/**
 * Brand colours — the two a site picks in Admin → CMS Pages → Footer
 * Settings: `primaryColor` (buttons, active navigation, links, focus rings)
 * and `secondaryColor` (the accent). The admin console and the mobile app
 * re-tint from them at runtime; no rebuild.
 *
 * One source of truth: `footer.config.primaryColor / secondaryColor`, which is
 * per broker like the rest of footer.config (systemSettings TENANT_KEYS), so a
 * broker's colours are its own and never reach another broker or the platform.
 *
 * Each colour is resolved on its own:
 *   1. the site's own Footer Settings value;
 *   2. else Tenant.branding — what the SUPER_ADMIN entered when creating the
 *      broker (Admin → Brokers / POST /api/admin/tenants), so those still apply
 *      until the broker picks its own;
 *   3. else '' — the console's / app's default palette.
 *
 * Only '#RRGGBB' is ever stored or served (upper-case). Anything else — old
 * data, a typo through the tenants API — reads as unset rather than reaching
 * a stylesheet.
 */
const HEX_COLOR = /^#[0-9A-F]{6}$/i;
const COLOR_KEYS = Object.freeze(['primaryColor', 'secondaryColor']);
const COLOR_LABELS = Object.freeze({ primaryColor: 'Primary colour', secondaryColor: 'Accent colour' });

/** '#0ea5e9' → '#0EA5E9'; blank → ''; anything else → null (invalid). */
const normaliseColor = (v) => {
  if (v === undefined || v === null) return '';
  const s = String(v).trim();
  if (!s) return '';
  return HEX_COLOR.test(s) ? s.toUpperCase() : null;
};

/** A colour as served: valid '#RRGGBB', or '' (never an invalid value). */
const cleanColor = (v) => normaliseColor(v) || '';

/** { primaryColor, secondaryColor } — each the site's own, else the fallback's, else ''. */
const pickColors = (own, fallback) => {
  const o = own || {};
  const f = fallback || {};
  const out = {};
  for (const k of COLOR_KEYS) out[k] = cleanColor(o[k]) || cleanColor(f[k]);
  return out;
};

/** Tenant.branding's colours (cleaned) for a tenant id; '' each when none. */
async function brandingColors(tenantId) {
  if (!tenantId) return pickColors(null, null);
  const Tenant = require('../models/Tenant');
  const doc = await Tenant.findById(tenantId).select('branding').lean();
  return pickColors(doc && doc.branding, null);
}

/** The tenant whose Tenant.branding is this request's fallback: the site's, else the platform's. */
async function _siteTenantId() {
  const ctx = require('../context/tenantContext');
  const id = ctx.currentTenantId();
  if (id) return id;
  const def = await require('./tenantService').defaultTenant();
  return def ? def.id : null;
}

/**
 * The colours in force on the current site (request context), given its
 * footer.config. Tenant.branding is read only when a colour is missing.
 */
async function siteColors(footerCfg) {
  const own = pickColors(footerCfg, null);
  if (COLOR_KEYS.every((k) => own[k])) return own;
  return pickColors(own, await brandingColors(await _siteTenantId()));
}

/** Tenant.branding's colours for the current site — what a blank footer colour falls back to. */
async function inheritedColors() {
  return brandingColors(await _siteTenantId());
}

module.exports = {
  HEX_COLOR,
  COLOR_KEYS,
  COLOR_LABELS,
  normaliseColor,
  cleanColor,
  pickColors,
  brandingColors,
  siteColors,
  inheritedColors,
};
