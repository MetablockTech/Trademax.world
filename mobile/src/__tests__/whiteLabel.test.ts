import fs from 'fs';
import os from 'os';
import path from 'path';

import { classifyLink } from '@/utils/htmlParse';

/**
 * One codebase, one app per white-label broker (docs/WHITE-LABEL.md):
 * app.config.js lays brands/<slug>/brand.json over app.json when BRAND is
 * set, eas.json carries each broker's build profiles, `npm run brand:new`
 * scaffolds both, and the app answers only its own build's link scheme.
 */

type Config = Record<string, any>;
interface ResolveOpts {
  env?: Record<string, string | undefined>;
  projectRoot?: string;
  warn?: (message: string) => void;
}
const appConfig = require('../../app.config.js') as ((ctx: { config: Config }) => Config) & {
  resolveAppConfig: (config: Config, opts?: ResolveOpts) => Config;
  listBrands: (brandsDir: string) => string[];
};
const { scaffoldBrand } = require('../../scripts/brand-new.js') as {
  scaffoldBrand: (slug: string, opts?: { name?: string; domain?: string; root?: string }) => { brand: Config; profiles: string[] };
};

const ROOT = path.join(__dirname, '../..');
const readJson = (p: string): Config => JSON.parse(fs.readFileSync(p, 'utf8')) as Config;
const appJson = (): Config => readJson(path.join(ROOT, 'app.json')).expo as Config;
const resolve = (env: ResolveOpts['env'], opts: Omit<ResolveOpts, 'env'> = {}): Config =>
  appConfig.resolveAppConfig(appJson(), { warn: () => undefined, projectRoot: ROOT, ...opts, env });

const scratchDirs: string[] = [];
afterAll(() => {
  for (const dir of scratchDirs) fs.rmSync(dir, { recursive: true, force: true });
});

/** A throwaway mobile/ root: app.json, eas.json and the template brand, plus any brands given. */
const scratchRoot = (brands: Record<string, Config> = {}): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'white-label-'));
  scratchDirs.push(root);
  fs.copyFileSync(path.join(ROOT, 'app.json'), path.join(root, 'app.json'));
  fs.copyFileSync(path.join(ROOT, 'eas.json'), path.join(root, 'eas.json'));
  fs.cpSync(path.join(ROOT, 'brands', 'example'), path.join(root, 'brands', 'example'), { recursive: true });
  for (const [slug, brand] of Object.entries(brands)) {
    const dir = path.join(root, 'brands', slug);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'brand.json'), JSON.stringify(brand));
    fs.writeFileSync(path.join(dir, 'icon.png'), 'png');
    fs.writeFileSync(path.join(dir, 'adaptive-icon.png'), 'png');
  }
  return root;
};

const ACME: Config = {
  name: 'Acme Markets',
  slug: 'acme-markets',
  scheme: 'acmemarkets',
  iosBundleIdentifier: 'com.acme.markets',
  androidPackage: 'com.acme.markets',
  apiBaseUrl: 'https://trade.acme.com/',
};

describe('app.config.js', () => {
  it('with no BRAND it is app.json, untouched', () => {
    const base = appJson();
    expect(appConfig.resolveAppConfig(base, { env: {} })).toBe(base);
    expect(appConfig.resolveAppConfig(base, { env: { BRAND: '  ' } })).toBe(base);
  });

  it("BRAND=example lays the template's identity, icons and domain over the platform app", () => {
    const base = appJson();
    const out = resolve({ BRAND: 'example' });
    const brand = readJson(path.join(ROOT, 'brands/example/brand.json'));

    expect(out).toMatchObject({
      name: brand.name,
      slug: brand.slug,
      version: base.version,
      scheme: brand.scheme,
      icon: './brands/example/icon.png',
      ios: { bundleIdentifier: brand.iosBundleIdentifier },
      android: {
        package: brand.androidPackage,
        adaptiveIcon: { foregroundImage: './brands/example/adaptive-icon.png', backgroundColor: brand.adaptiveIconBackgroundColor },
      },
      extra: { apiBaseUrl: brand.apiBaseUrl, wsUrl: 'wss://trade.example.com/ws', brand: 'example', enableMockFeed: false },
    });
    for (const file of [out.icon, out.android.adaptiveIcon.foregroundImage]) expect(fs.existsSync(path.join(ROOT, file))).toBe(true);
    // No splash.png of its own → a plain splash, never the platform's logo.
    expect(base.splash?.image).toBeTruthy();
    expect(out.splash?.image).toBeUndefined();

    // Everything that is not identity is the platform app's, unchanged.
    expect(out.plugins).toEqual(base.plugins);
    expect(out.android.permissions).toEqual(base.android.permissions);
    expect(out.ios.infoPlist).toEqual(base.ios.infoPlist);
    expect(out.orientation).toBe(base.orientation);
  });

  it("never changes app.json's own object", () => {
    const base = appJson();
    const before = JSON.stringify(base);
    appConfig.resolveAppConfig(base, { env: { BRAND: 'example' }, warn: () => undefined });
    expect(JSON.stringify(base)).toBe(before);
  });

  it('the socket follows the domain unless the brand names its own; version and EAS project are optional', () => {
    const root = scratchRoot({
      acme: ACME,
      beta: { ...ACME, slug: 'beta', scheme: 'beta', androidPackage: 'com.beta.app', iosBundleIdentifier: 'com.beta.app', wsUrl: 'wss://ws.beta.com/socket', version: '2.3.0', easProjectId: 'abc-123' },
    });
    const acme = resolve({ BRAND: 'acme' }, { projectRoot: root });
    expect(acme.extra).toMatchObject({ apiBaseUrl: 'https://trade.acme.com', wsUrl: 'wss://trade.acme.com/ws' });
    expect(acme.version).toBe(appJson().version);
    expect(acme.extra.eas).toBeUndefined();

    const beta = resolve({ BRAND: 'beta' }, { projectRoot: root });
    expect(beta.extra).toMatchObject({ wsUrl: 'wss://ws.beta.com/socket', eas: { projectId: 'abc-123' } });
    expect(beta.version).toBe('2.3.0');
  });

  it('refuses a brand it cannot build, naming the problem', () => {
    const root = scratchRoot({
      typo: { ...ACME, androidPackge: 'x' },
      nodomain: { ...ACME, apiBaseUrl: '' },
      platform: { ...ACME, scheme: 'forexmt5' },
      samepkg: { ...ACME, androidPackage: 'com.forexmt5.app' },
      badscheme: { ...ACME, scheme: 'Acme Markets' },
    });
    const run = (BRAND: string, extra: Record<string, string> = {}) => () => resolve({ BRAND, ...extra }, { projectRoot: root });

    expect(run('nope')).toThrow(/no brands\/nope\/brand\.json\. Brands: badscheme, example, nodomain/);
    expect(run('../app')).toThrow(/folder under brands/);
    expect(run('typo')).toThrow(/unknown key\(s\) in brand\.json: androidPackge/);
    expect(run('nodomain')).toThrow(/"apiBaseUrl" is required/);
    expect(run('platform')).toThrow(/"scheme" "forexmt5" is the platform app's own/);
    expect(run('samepkg')).toThrow(/"androidPackage" "com\.forexmt5\.app" is the platform app's own/);
    expect(run('badscheme')).toThrow(/not a valid URL scheme/);

    fs.rmSync(path.join(root, 'brands/nodomain/icon.png'));
    fs.writeFileSync(path.join(root, 'brands/nodomain/brand.json'), JSON.stringify(ACME));
    expect(run('nodomain')).toThrow(/brand image "icon" not found: brands\/nodomain\/icon\.png/);

    // The template is fine to inspect, never to ship.
    expect(run('example', { EAS_BUILD: 'true' })).toThrow(/is the template/);
  });

  it('warns when an EXPO_PUBLIC_ URL (shell or .env) would override the broker domain, or the domain is plain http', () => {
    const root = scratchRoot({ acme: { ...ACME, apiBaseUrl: 'http://trade.acme.com' } });
    const warnings: string[] = [];
    resolve(
      { BRAND: 'acme', EXPO_PUBLIC_API_BASE_URL: 'http://10.0.2.2:5080', EXPO_PUBLIC_WS_URL: 'ws://10.0.2.2:5080/ws' },
      { projectRoot: root, warn: (m) => warnings.push(m) },
    );
    expect(warnings.join('\n')).toMatch(/plain http/);
    expect(warnings.join('\n')).toMatch(/EXPO_PUBLIC_API_BASE_URL=http:\/\/10\.0\.2\.2:5080 .* overrides the brand's http:\/\/trade\.acme\.com/);
    expect(warnings.join('\n')).toMatch(/EXPO_PUBLIC_WS_URL=ws:\/\/10\.0\.2\.2:5080\/ws .* overrides the brand's ws:\/\/trade\.acme\.com\/ws/);
  });

  it('every brand folder builds, has its EAS profiles, and no two apps share an identity', () => {
    const eas = readJson(path.join(ROOT, 'eas.json'));
    const base = appJson();
    const brands = appConfig.listBrands(path.join(ROOT, 'brands'));
    expect(brands).toContain('example');

    const seen: Record<string, Set<string>> = {
      scheme: new Set([base.scheme]),
      package: new Set([base.android.package]),
      bundleIdentifier: new Set([base.ios.bundleIdentifier]),
      slug: new Set([base.slug]),
    };
    for (const slug of brands) {
      const out = resolve({ BRAND: slug });
      for (const [key, value] of [
        ['scheme', out.scheme],
        ['package', out.android.package],
        ['bundleIdentifier', out.ios.bundleIdentifier],
        ['slug', out.slug],
      ] as const) {
        expect(seen[key]!.has(value)).toBe(false);
        seen[key]!.add(value);
      }
      expect(eas.build[slug]).toEqual(expect.objectContaining({ extends: 'production', env: expect.objectContaining({ BRAND: slug }) }));
      expect(eas.build[`${slug}-apk`]).toEqual(
        expect.objectContaining({ extends: 'production', env: expect.objectContaining({ BRAND: slug }), android: { buildType: 'apk' } }),
      );
    }
  });

  it("eas.json keeps the platform app's own profiles as they were", () => {
    const { build } = readJson(path.join(ROOT, 'eas.json'));
    expect(build.development).toEqual({ developmentClient: true, distribution: 'internal' });
    expect(build.preview).toEqual({ distribution: 'internal' });
    expect(build.production).toEqual({ autoIncrement: true });
  });
});

describe('npm run brand:new', () => {
  it('copies the template into a buildable brand and adds its two profiles', () => {
    const root = scratchRoot();
    const { brand, profiles } = scaffoldBrand('acme-markets', { name: 'Acme Markets', domain: 'Trade.Acme.com', root });
    expect(profiles).toEqual(['acme-markets', 'acme-markets-apk']);
    expect(brand).toMatchObject({ name: 'Acme Markets', slug: 'acme-markets', scheme: 'acmemarkets', apiBaseUrl: 'https://trade.acme.com', wsUrl: null });
    expect(brand.template).toBeUndefined();
    for (const f of ['brand.json', 'icon.png', 'adaptive-icon.png']) expect(fs.existsSync(path.join(root, 'brands/acme-markets', f))).toBe(true);

    const eas = readJson(path.join(root, 'eas.json'));
    expect(eas.build['acme-markets-apk']).toEqual({ extends: 'production', env: { BRAND: 'acme-markets' }, android: { buildType: 'apk' } });
    expect(eas.build['acme-markets']).toEqual({ extends: 'production', env: { BRAND: 'acme-markets' } });
    expect(eas.build.production).toEqual({ autoIncrement: true });

    const out = resolve({ BRAND: 'acme-markets' }, { projectRoot: root });
    expect(out).toMatchObject({ name: 'Acme Markets', scheme: 'acmemarkets', extra: { wsUrl: 'wss://trade.acme.com/ws' } });
  });

  it("refuses to overwrite a broker's folder or profiles", () => {
    const root = scratchRoot();
    scaffoldBrand('acme', { domain: 'trade.acme.com', root });
    const file = path.join(root, 'brands/acme/brand.json');
    fs.writeFileSync(file, '{"edited":true}');
    const easBefore = fs.readFileSync(path.join(root, 'eas.json'), 'utf8');

    expect(() => scaffoldBrand('acme', { root })).toThrow(/already exists; not overwriting/);
    expect(fs.readFileSync(file, 'utf8')).toBe('{"edited":true}');

    // A profile with the name but no folder: also refused, and nothing is left behind.
    fs.rmSync(path.join(root, 'brands/acme'), { recursive: true });
    expect(() => scaffoldBrand('acme', { root })).toThrow(/already has build profile\(s\) acme, acme-apk/);
    expect(fs.existsSync(path.join(root, 'brands/acme'))).toBe(false);
    expect(fs.readFileSync(path.join(root, 'eas.json'), 'utf8')).toBe(easBefore);

    expect(() => scaffoldBrand('production', { root })).toThrow(/reserved/);
    expect(() => scaffoldBrand('Acme!', { root })).toThrow(/slug:/);
  });
});

describe("the build's link scheme at runtime", () => {
  const load = (expoConfig: Config | null): typeof import('@/constants/brand') => {
    let mod!: typeof import('@/constants/brand');
    jest.isolateModules(() => {
      jest.doMock('expo-constants', () => ({ __esModule: true, default: { expoConfig } }));
      mod = require('@/constants/brand') as typeof import('@/constants/brand');
    });
    return mod;
  };

  it("is the config's scheme, else the platform's", () => {
    expect(load({ scheme: 'acmemarkets' })).toMatchObject({ APP_SCHEME: 'acmemarkets', APP_LINK_PREFIX: 'acmemarkets://' });
    expect(load({ scheme: ['AcmeMarkets', 'other'] }).APP_SCHEME).toBe('acmemarkets');
    expect(load({ scheme: ' ' }).APP_SCHEME).toBe('forexmt5');
    expect(load({}).APP_SCHEME).toBe('forexmt5');
    expect(load(null).APP_LINK_PREFIX).toBe('forexmt5://');
  });

  it("a broker's app follows its own links and not the platform's", () => {
    expect(classifyLink('acmemarkets://plans', { appScheme: 'acmemarkets' })).toEqual({ kind: 'internal', path: 'acmemarkets://plans' });
    expect(classifyLink('forexmt5://plans', { appScheme: 'acmemarkets' })).toEqual({ kind: 'ignore' });
    expect(classifyLink('forexmt5://plans')).toEqual({ kind: 'internal', path: 'forexmt5://plans' });
  });

  it("every classifyLink call in the app passes the build's scheme", () => {
    const sources = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) return e.name === '__tests__' ? [] : sources(p);
        return /\.tsx?$/.test(e.name) && !p.endsWith(path.join('utils', 'htmlParse.ts')) ? [p] : [];
      });
    const calls = sources(path.join(ROOT, 'src')).flatMap((f) => fs.readFileSync(f, 'utf8').match(/classifyLink\([^)]*\)/g) ?? []);
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) expect(call).toContain('appScheme: APP_SCHEME');
  });
});
