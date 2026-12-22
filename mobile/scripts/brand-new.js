#!/usr/bin/env node
/**
 * Scaffold a white-label broker's app: brands/<slug>/ from the template
 * (brands/example) plus its two EAS build profiles in eas.json.
 *
 *   npm run brand:new -- <slug> [--name "Acme Markets"] [--domain trade.acme.com]
 *
 * Refuses when brands/<slug> or either eas.json profile already exists, so it
 * never overwrites a broker's files. See docs/WHITE-LABEL.md.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const TEMPLATE = 'example';
/** Profile names a broker slug must not shadow. */
const RESERVED = new Set(['development', 'preview', 'production', 'example', 'template', 'base']);

const titleCase = (slug) =>
  slug
    .split('-')
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ');

/** "https://Trade.Acme.com/" or "trade.acme.com" → "https://trade.acme.com". */
const toApiBaseUrl = (domain) => {
  const raw = String(domain).trim();
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  const url = new URL(withScheme);
  if (url.pathname !== '/' || url.search || url.hash) throw new Error(`--domain takes a host, not a path: ${domain}`);
  return `${url.protocol}//${url.host.toLowerCase()}`;
};

/**
 * Creates brands/<slug> and its eas.json profiles. Returns what it wrote.
 * `root` is the mobile/ folder (tests point it at a scratch copy).
 */
function scaffoldBrand(slug, { name, domain, root = ROOT } = {}) {
  if (!/^[a-z][a-z0-9-]{1,38}[a-z0-9]$/.test(slug || '')) {
    throw new Error('slug: 3-40 characters, lower-case letters, digits and dashes, starting with a letter (e.g. acme or acme-markets)');
  }
  if (RESERVED.has(slug)) throw new Error(`slug "${slug}" is reserved`);

  const brandsDir = path.join(root, 'brands');
  const templateDir = path.join(brandsDir, TEMPLATE);
  const brandDir = path.join(brandsDir, slug);
  const easPath = path.join(root, 'eas.json');

  if (fs.existsSync(brandDir)) throw new Error(`brands/${slug} already exists; not overwriting it`);
  const template = JSON.parse(fs.readFileSync(path.join(templateDir, 'brand.json'), 'utf8'));
  const eas = JSON.parse(fs.readFileSync(easPath, 'utf8'));
  eas.build = eas.build || {};
  const profiles = [slug, `${slug}-apk`];
  const taken = profiles.filter((p) => p in eas.build);
  if (taken.length) throw new Error(`eas.json already has build profile(s) ${taken.join(', ')}; not overwriting`);

  const id = slug.replace(/-/g, '');
  const apiBaseUrl = domain ? toApiBaseUrl(domain) : '';
  const brand = {
    $comment: `White-label app for ${name || titleCase(slug)}. Build: npx eas build -p android --profile ${slug}-apk. Fields: mobile/docs/WHITE-LABEL.md.`,
    name: name || titleCase(slug),
    slug,
    version: null,
    scheme: id,
    // Placeholders: set the broker's own before the first store upload; a
    // published app's package / bundle id can never change.
    iosBundleIdentifier: `com.${id}.app`,
    androidPackage: `com.${id}.app`,
    apiBaseUrl,
    // null = derived from apiBaseUrl (wss://<domain>/ws), so changing the
    // domain can never leave the socket on the old one.
    wsUrl: null,
    splashBackgroundColor: template.splashBackgroundColor || '#FFFFFF',
    adaptiveIconBackgroundColor: template.adaptiveIconBackgroundColor || '#FFFFFF',
    icon: 'icon.png',
    adaptiveIcon: 'adaptive-icon.png',
    splash: null,
    easProjectId: null,
    owner: null,
  };

  // mkdir without `recursive` fails if the folder appeared meanwhile: never an overwrite.
  fs.mkdirSync(brandDir);
  const written = [];
  try {
    for (const entry of fs.readdirSync(templateDir, { withFileTypes: true })) {
      if (!entry.isFile() || entry.name === 'brand.json') continue;
      fs.copyFileSync(path.join(templateDir, entry.name), path.join(brandDir, entry.name), fs.constants.COPYFILE_EXCL);
      written.push(`brands/${slug}/${entry.name}`);
    }
    fs.writeFileSync(path.join(brandDir, 'brand.json'), `${JSON.stringify(brand, null, 2)}\n`, { flag: 'wx' });
    written.push(`brands/${slug}/brand.json`);

    // The template's profiles, re-pointed: whatever shape example has, the broker gets.
    for (const profile of profiles) {
      const from = eas.build[profile.replace(slug, TEMPLATE)] || { extends: 'production' };
      eas.build[profile] = { ...JSON.parse(JSON.stringify(from)), env: { ...(from.env || {}), BRAND: slug } };
    }
    fs.writeFileSync(easPath, `${JSON.stringify(eas, null, 2)}\n`);
    written.push(`eas.json (profiles ${profiles.join(', ')})`);
  } catch (error) {
    fs.rmSync(brandDir, { recursive: true, force: true });
    throw error;
  }
  return { brandDir, brand, profiles, written };
}

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const eq = /^--([a-z]+)=(.*)$/.exec(arg);
    if (eq) out[eq[1]] = eq[2];
    else if (arg.startsWith('--')) {
      out[arg.slice(2)] = argv[i + 1];
      i += 1;
    } else out._.push(arg);
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const slug = args._[0];
  if (!slug || args.help) {
    console.log('Usage: npm run brand:new -- <slug> [--name "Acme Markets"] [--domain trade.acme.com]');
    process.exit(slug ? 0 : 1);
  }
  try {
    const { brand, profiles, written } = scaffoldBrand(slug, { name: args.name, domain: args.domain });
    console.log(`Created ${brand.name}:`);
    for (const w of written) console.log(`  ${w}`);
    console.log(`
Next (docs/WHITE-LABEL.md):
  1. Edit brands/${slug}/brand.json: ${brand.apiBaseUrl ? '' : 'apiBaseUrl / wsUrl (the broker\'s domain), '}androidPackage, iosBundleIdentifier, scheme.
  2. Replace brands/${slug}/icon.png and adaptive-icon.png with the broker's artwork (1024x1024 PNG).
  3. Check it: BRAND=${slug} npx expo config --type public
  4. Link EAS once: BRAND=${slug} npx eas init, then put the project id in brand.json "easProjectId".
  5. Build: npx eas build -p android --profile ${profiles[1]}`);
  } catch (error) {
    console.error(`brand:new: ${error.message}`);
    process.exit(1);
  }
}

if (require.main === module) main();

module.exports = { scaffoldBrand, toApiBaseUrl };
