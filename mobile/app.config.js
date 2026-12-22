/**
 * Expo app config: one codebase, one app per white-label broker.
 *
 * app.json is the platform's own app and stays the base. With BRAND unset
 * this returns it untouched, so `expo config` is exactly app.json. With
 * BRAND=<slug> it lays brands/<slug>/brand.json over it: name, slug,
 * version, bundle id / package, deep-link scheme, icons, colours, and the
 * broker's domain as extra.apiBaseUrl / extra.wsUrl. src/constants/env.ts
 * reads those, and an EXPO_PUBLIC_API_BASE_URL / EXPO_PUBLIC_WS_URL still
 * wins over them.
 *
 * The backend tells brokers apart by the request's Host alone
 * (backend/src/middleware/resolveTenant.js), so pointing the app at the
 * broker's domain is what makes every server-side setting, page and switch
 * that broker's.
 *
 * On EAS, BRAND has to come from the build profile's `env` (eas.json). A
 * variable set only in your shell is seen when the CLI reads this file
 * locally but never reaches the build server, which would then build the
 * platform's app.
 *
 * How to add a broker: docs/WHITE-LABEL.md.
 */
'use strict';

const fs = require('fs');
const path = require('path');

/** Every key brand.json may hold. Anything else is refused, so a typo cannot silently fall back. */
const KNOWN_KEYS = new Set([
  'template',
  'name',
  'slug',
  'version',
  'scheme',
  'iosBundleIdentifier',
  'androidPackage',
  'apiBaseUrl',
  'wsUrl',
  'splashBackgroundColor',
  'adaptiveIconBackgroundColor',
  'icon',
  'adaptiveIcon',
  'splash',
  'easProjectId',
  'owner',
]);

const RE = {
  brandDir: /^[a-z0-9][a-z0-9-]*$/,
  slug: /^[a-z0-9][a-z0-9_-]*$/,
  scheme: /^[a-z][a-z0-9+.-]*$/,
  androidPackage: /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/,
  iosBundleIdentifier: /^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+$/,
  color: /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/,
};

/** Same rule as deriveWsUrl in src/constants/env.ts: the socket lives at <api>/ws. */
function deriveWsUrl(apiBaseUrl) {
  const base = String(apiBaseUrl).replace(/\/+$/, '');
  if (/^https:/i.test(base)) return `${base.replace(/^https:/i, 'wss:')}/ws`;
  if (/^http:/i.test(base)) return `${base.replace(/^http:/i, 'ws:')}/ws`;
  return undefined;
}

/** Names of the brand folders that have a brand.json. */
function listBrands(brandsDir) {
  try {
    return fs
      .readdirSync(brandsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && fs.existsSync(path.join(brandsDir, d.name, 'brand.json')))
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
}

const firstScheme = (scheme) => (Array.isArray(scheme) ? scheme[0] : scheme);

/**
 * The app config for one build.
 *
 * @param config      app.json's `expo` object (Expo passes it in).
 * @param opts.env    where BRAND / EXPO_PUBLIC_* are read from (process.env).
 * @param opts.projectRoot  the folder holding brands/ (this file's).
 * @param opts.warn   where non-fatal problems are reported.
 */
function resolveAppConfig(config, opts = {}) {
  const env = opts.env || process.env;
  const projectRoot = opts.projectRoot || __dirname;
  const warn = opts.warn || ((message) => console.warn(message));

  const brandName = String(env.BRAND || '').trim();
  if (!brandName) return config;

  const brandsDir = path.join(projectRoot, 'brands');
  const fail = (message) => {
    throw new Error(`BRAND=${brandName}: ${message} (see docs/WHITE-LABEL.md)`);
  };

  if (!RE.brandDir.test(brandName)) fail('a brand name is a folder under brands/: lower-case letters, digits and dashes');
  const brandDir = path.join(brandsDir, brandName);
  const brandFile = path.join(brandDir, 'brand.json');
  if (!fs.existsSync(brandFile)) {
    const known = listBrands(brandsDir);
    fail(`no brands/${brandName}/brand.json. Brands: ${known.length ? known.join(', ') : '(none)'}`);
  }

  let brand;
  try {
    brand = JSON.parse(fs.readFileSync(brandFile, 'utf8'));
  } catch (error) {
    fail(`brands/${brandName}/brand.json is not valid JSON: ${error.message}`);
  }
  if (!brand || typeof brand !== 'object' || Array.isArray(brand)) fail(`brands/${brandName}/brand.json must be an object`);

  const unknown = Object.keys(brand).filter((k) => !k.startsWith('$') && !KNOWN_KEYS.has(k));
  if (unknown.length) fail(`unknown key(s) in brand.json: ${unknown.join(', ')}`);

  if (brand.template && env.EAS_BUILD === 'true') {
    fail(`brands/${brandName} is the template, not a broker. Scaffold one: npm run brand:new -- <slug>`);
  }

  const text = (key, { required = false } = {}) => {
    const value = brand[key];
    if (value === undefined || value === null || value === '') {
      if (required) fail(`brand.json "${key}" is required`);
      return undefined;
    }
    if (typeof value !== 'string' || !value.trim()) fail(`brand.json "${key}" must be a non-empty string`);
    return value.trim();
  };
  const matching = (key, re, what, opt) => {
    const value = text(key, opt);
    if (value !== undefined && !re.test(value)) fail(`brand.json "${key}" ${JSON.stringify(value)} is not ${what}`);
    return value;
  };

  const name = text('name', { required: true });
  const slug = matching('slug', RE.slug, 'a valid Expo slug (lower-case letters, digits, - and _)') || brandName;
  const version = text('version');
  const scheme = matching('scheme', RE.scheme, 'a valid URL scheme (lower-case, starts with a letter)', { required: true });
  const iosBundleIdentifier = matching('iosBundleIdentifier', RE.iosBundleIdentifier, 'a valid iOS bundle identifier', { required: true });
  const androidPackage = matching('androidPackage', RE.androidPackage, 'a valid Android package name', { required: true });
  const splashBackgroundColor = matching('splashBackgroundColor', RE.color, 'a #RRGGBB colour');
  const adaptiveIconBackgroundColor = matching('adaptiveIconBackgroundColor', RE.color, 'a #RRGGBB colour');
  const easProjectId = text('easProjectId');
  const owner = text('owner');

  const apiBaseUrl = text('apiBaseUrl', { required: true }).replace(/\/+$/, '');
  if (!/^https?:\/\/[^/\s]+/i.test(apiBaseUrl)) fail(`brand.json "apiBaseUrl" must be the broker's http(s) URL, got ${JSON.stringify(apiBaseUrl)}`);
  const wsUrl = (text('wsUrl') || deriveWsUrl(apiBaseUrl)).replace(/\/+$/, '');
  if (!/^wss?:\/\/[^/\s]+/i.test(wsUrl)) fail(`brand.json "wsUrl" must be a ws(s):// URL, got ${JSON.stringify(wsUrl)}`);

  // Two apps on one phone must not share an identity with the platform's own.
  const clashes = [
    ['scheme', scheme, firstScheme(config.scheme)],
    ['androidPackage', androidPackage, config.android && config.android.package],
    ['iosBundleIdentifier', iosBundleIdentifier, config.ios && config.ios.bundleIdentifier],
    ['slug', slug, config.slug],
  ].filter(([, mine, base]) => base && String(mine).toLowerCase() === String(base).toLowerCase());
  for (const [key, value] of clashes) fail(`brand.json "${key}" ${JSON.stringify(value)} is the platform app's own; a broker app needs its own`);

  /** A brand image: brands/<slug>/<file>, as a project-relative path Expo resolves. */
  const image = (key, fallbackFile, { required }) => {
    const file = text(key) || fallbackFile;
    const absolute = path.resolve(brandDir, file);
    if (!fs.existsSync(absolute)) {
      if (required || text(key)) fail(`brand image "${key}" not found: ${path.relative(projectRoot, absolute).split(path.sep).join('/')}`);
      return undefined;
    }
    return `./${path.relative(projectRoot, absolute).split(path.sep).join('/')}`;
  };
  const icon = image('icon', 'icon.png', { required: true });
  const adaptiveIcon = image('adaptiveIcon', 'adaptive-icon.png', { required: true });
  const splashImage = image('splash', 'splash.png', { required: false });

  // Not fatal, but each of these ships a broken or mis-pointed app.
  if (brand.template) warn(`[brand] brands/${brandName} is the TEMPLATE. Scaffold a real broker with: npm run brand:new -- <slug>`);
  if (/^http:/i.test(apiBaseUrl)) warn(`[brand] ${brandName}: apiBaseUrl is plain http (${apiBaseUrl}); Android release builds refuse cleartext traffic. Use the broker's https:// domain.`);
  const apiOverride = String(env.EXPO_PUBLIC_API_BASE_URL || '').trim();
  if (apiOverride && apiOverride.replace(/\/+$/, '') !== apiBaseUrl) {
    warn(`[brand] ${brandName}: EXPO_PUBLIC_API_BASE_URL=${apiOverride} (shell or .env) overrides the brand's ${apiBaseUrl} in this build. Unset it, or build with EXPO_NO_DOTENV=1.`);
  }
  const wsOverride = String(env.EXPO_PUBLIC_WS_URL || '').trim();
  if (wsOverride && wsOverride.replace(/\/+$/, '') !== wsUrl) {
    warn(`[brand] ${brandName}: EXPO_PUBLIC_WS_URL=${wsOverride} (shell or .env) overrides the brand's ${wsUrl} in this build. Unset it, or build with EXPO_NO_DOTENV=1.`);
  }

  // A deep copy, so app.json's object is never changed under Expo's feet.
  const out = JSON.parse(JSON.stringify(config));
  out.name = name;
  out.slug = slug;
  if (version) out.version = version;
  if (owner) out.owner = owner;
  out.scheme = scheme;
  out.icon = icon;
  // The splash image is identity too: a broker without its own splash.png
  // gets a plain splash, never the platform's logo.
  out.splash = { ...(out.splash || {}) };
  if (splashImage) out.splash.image = splashImage;
  else delete out.splash.image;
  if (splashBackgroundColor) out.splash.backgroundColor = splashBackgroundColor;
  out.ios = { ...(out.ios || {}), bundleIdentifier: iosBundleIdentifier };
  out.android = { ...(out.android || {}), package: androidPackage };
  out.android.adaptiveIcon = { ...(out.android.adaptiveIcon || {}), foregroundImage: adaptiveIcon };
  if (adaptiveIconBackgroundColor) out.android.adaptiveIcon.backgroundColor = adaptiveIconBackgroundColor;
  out.extra = { ...(out.extra || {}), apiBaseUrl, wsUrl, brand: brandName };
  if (easProjectId) out.extra.eas = { ...(out.extra.eas || {}), projectId: easProjectId };
  return out;
}

module.exports = ({ config }) => resolveAppConfig(config);
module.exports.resolveAppConfig = resolveAppConfig;
module.exports.deriveWsUrl = deriveWsUrl;
module.exports.listBrands = listBrands;
