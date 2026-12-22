/**
 * GET /api/tenant/config — who this site is, for the admin console and the
 * apps: the broker's name, logo, colours, support contacts,
 * which features are on and which markets it trades. Public; resolved from
 * the Host the request came in on (middleware/resolveTenant), so the same
 * build serves every broker.
 *
 * The platform itself (DEFAULT) keeps its existing identity: the name and
 * logo from Admin → CMS Pages → Footer Settings, as before. A broker's comes
 * from its Tenant record, with its own footer logo as a fallback. Nothing
 * here is secret.
 *
 * Colours (`branding.primaryColor / secondaryColor`, '#RRGGBB' or '' for the
 * default palette) come from the site's own Footer Settings, each falling
 * back to its Tenant.branding — services/brandColors, the same rule the
 * public footer endpoint (/api/cms/footer-links) uses.
 */
const express = require('express');

const Tenant = require('../models/Tenant');
const brandColors = require('../services/brandColors');
const systemSettings = require('../services/systemSettings.service');
const tenantService = require('../services/tenantService');
const { asyncHandler, sendSuccess } = require('../utils/errors');

const { FEATURES, MARKETS } = Tenant;
const router = express.Router();

/** Every feature switch resolved: unset means on. */
const resolveFeatures = (stored) => {
  const map = stored instanceof Map ? Object.fromEntries(stored) : (stored || {});
  return Object.fromEntries(FEATURES.map((k) => [k, map[k] !== false]));
};

router.get('/config', asyncHandler(async (req, res) => {
  const t = req.tenant || (await tenantService.defaultTenant());
  const doc = t ? await Tenant.findById(t.id).lean() : null;
  const footer = (await systemSettings.getSetting('footer.config')) || {};
  const branding = (doc && doc.branding) || {};
  const isDefault = !doc || !!doc.isDefault;
  // Whether this site takes online payments (its own gateway, or the
  // platform's env) — so the deposit form does not offer a dead option.
  const gateway = await require('../services/paymentGateway').forTenant(doc ? String(doc._id) : null);

  res.set('Cache-Control', 'public, max-age=60');
  sendSuccess(res, {
    id: doc ? String(doc._id) : null,
    code: doc ? doc.code : 'DEFAULT',
    isDefault,
    name: (isDefault ? footer.brand : doc.name) || (doc && doc.name) || footer.brand || '',
    branding: {
      logoUrl: branding.logoUrl || footer.logoUrl || '',
      faviconUrl: branding.faviconUrl || '',
      ...brandColors.pickColors(footer, branding),
    },
    support: (doc && doc.support) || { email: '', phone: '' },
    features: resolveFeatures(doc && doc.features),
    enabledMarkets: (doc && doc.enabledMarkets && doc.enabledMarkets.length) ? doc.enabledMarkets : [...MARKETS],
    payments: { online: gateway.isEnabled() },
  });
}));

module.exports = router;
module.exports.resolveFeatures = resolveFeatures;
