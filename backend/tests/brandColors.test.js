/**
 * Brand colours — footer.config.primaryColor / secondaryColor, per broker.
 *
 * Run:  node tests/brandColors.test.js
 *
 * No network, no database: the settings tables (SystemSetting for the
 * platform, TenantSetting per broker), the Tenant registry and the audit log
 * are in-memory stubs. Everything else is the shipped code — the settings
 * service with its per-broker routing and cache, the request's tenant
 * context, the CMS footer handlers and GET /api/tenant/config.
 *
 *   PUT /api/admin/cms/footer-config   validates '#RRGGBB', stores per site
 *   GET /api/admin/cms/footer-config   own colours + what a blank one inherits
 *   GET /api/cms/footer-links          config.primaryColor / secondaryColor (the app)
 *   GET /api/tenant/config             branding.primaryColor / secondaryColor (the console)
 */
const assert = require('assert');
const path = require('path');

const SRC = path.join(__dirname, '../src');
// The settings cache lives for the process; 1 ms so one test's rows never answer the next.
process.env.SETTINGS_CACHE_TTL_MS = '1';

let passed = 0;
let failed = 0;
const results = [];
async function test(name, fn) {
  try {
    await fn();
    passed++;
    results.push(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    results.push(`  ✗ ${name}\n      ${err.message.split('\n')[0]}`);
  }
}

const stub = (relPath, exports) => {
  const full = require.resolve(path.join(SRC, relPath));
  require.cache[full] = { id: full, filename: full, loaded: true, exports };
};
const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const q = (value) => {
  const query = { lean: async () => clone(value), select: () => query, sort: () => query };
  return query;
};

/* ── the tenants ───────────────────────────────────────────────────── */
const ID = (c) => c.repeat(24);
const DEF = { id: ID('d'), code: 'DEFAULT', name: 'Platform', isDefault: true };
const A = { id: ID('a'), code: 'ALPHA', name: 'Alpha Securities', isDefault: false };
const B = { id: ID('b'), code: 'BETA', name: 'Beta Markets', isDefault: false };
// C was created with colours by the SUPER_ADMIN — one valid, one not.
const C = { id: ID('c'), code: 'GAMMA', name: 'Gamma FX', isDefault: false };
const tenantDocs = new Map([
  [DEF.id, { _id: DEF.id, code: 'DEFAULT', name: 'Platform', isDefault: true, branding: {} }],
  [A.id, { _id: A.id, code: 'ALPHA', name: A.name, isDefault: false, branding: { primaryColor: '', secondaryColor: '' } }],
  [B.id, { _id: B.id, code: 'BETA', name: B.name, isDefault: false }],
  [C.id, { _id: C.id, code: 'GAMMA', name: C.name, isDefault: false, branding: { primaryColor: '#ff0000', secondaryColor: 'blue' } }],
]);

/* ── in-memory settings tables ─────────────────────────────────────── */
let platformRows = new Map(); // key → value
let brokerRows = new Map(); // `${tenantId}|${key}` → value
let audits = [];
stub('models/SystemSetting', {
  findOne: ({ key }) => q(platformRows.has(key) ? { key, value: platformRows.get(key) } : null),
  find: () => q([...platformRows].map(([key, value]) => ({ key, value }))),
  findOneAndUpdate: async ({ key }, { $set }) => { platformRows.set(key, clone($set.value)); },
});
stub('models/TenantSetting', {
  findOne: ({ tenantId, key }) => {
    const k = `${tenantId}|${key}`;
    return q(brokerRows.has(k) ? { tenantId, key, value: brokerRows.get(k) } : null);
  },
  find: ({ tenantId }) => q([...brokerRows].filter(([k]) => k.startsWith(`${tenantId}|`))
    .map(([k, value]) => ({ tenantId, key: k.split('|')[1], value }))),
  findOneAndUpdate: async ({ tenantId, key }, { $set }) => { brokerRows.set(`${tenantId}|${key}`, clone($set.value)); },
});
stub('models/Tenant', {
  findById: (id) => q(tenantDocs.get(String(id)) || null),
  FEATURES: ['wallet'],
  MARKETS: ['FOREX'],
  TRADING_MODES: ['B_BOOK'],
  normaliseHost: (h) => String(h || '').toLowerCase(),
});
stub('services/tenantService', { defaultTenant: async () => DEF });
stub('services/paymentGateway', { forTenant: async () => ({ isEnabled: () => false }) });
stub('models', { AuditLog: { create: async (doc) => { audits.push(doc); } } });
stub('models/CmsPage', { find: () => q([]) });
stub('models/User', {});

const { runWithTenant } = require(path.join(SRC, 'context/tenantContext'));
const colors = require(path.join(SRC, 'services/brandColors'));
const cms = require(path.join(SRC, 'controllers/cmsPageController'));
const tenantConfigRouter = require(path.join(SRC, 'routes/tenantConfig'));
const { brokerFields } = require(path.join(SRC, 'controllers/tenantController'));

const tenantConfig = tenantConfigRouter.stack.find((l) => l.route && l.route.path === '/config').route.stack[0].handle;

/** Run a shipped handler on a site, the way resolveTenant does: inside its tenant context. */
const onSite = (site, handler, body = {}) => runWithTenant(site, () => new Promise((resolve) => {
  let sent = null;
  const req = { body, query: {}, tenant: site, userId: 'admin1', user: { role: 'ADMIN' }, ip: '127.0.0.1', headers: {} };
  const res = {
    set: () => res,
    status: () => res,
    json: (b) => { sent = b; resolve({ body: sent && sent.data !== undefined ? sent.data : sent, error: null }); return res; },
  };
  const next = (e) => resolve({ body: null, error: e || null });
  Promise.resolve(handler(req, res, next)).catch((e) => resolve({ body: null, error: e }));
}));

const served = async (site) => {
  const footer = await onSite(site, cms.footerLinks);
  const config = await onSite(site, tenantConfig);
  assert.ok(!footer.error && !config.error, `reads failed: ${(footer.error || config.error || {}).message}`);
  const app = { primary: footer.body.config.primaryColor, secondary: footer.body.config.secondaryColor };
  const consoleSide = { primary: config.body.branding.primaryColor, secondary: config.body.branding.secondaryColor };
  // The app and the console are always told the same thing.
  assert.deepStrictEqual(consoleSide, app, `footer-links and tenant/config agree on ${site.code}`);
  return app;
};
const NONE = { primary: '', secondary: '' };

// Each test starts from empty tables; the 1 ms settings cache (set above) has lapsed by then.
const fresh = async () => {
  platformRows = new Map();
  brokerRows = new Map();
  audits = [];
  await new Promise((r) => setTimeout(r, 5));
};

(async () => {
  await test('a colour is #RRGGBB (upper-cased) or blank — nothing else', async () => {
    assert.strictEqual(colors.normaliseColor(' #0ea5e9 '), '#0EA5E9');
    assert.strictEqual(colors.normaliseColor(''), '');
    assert.strictEqual(colors.normaliseColor(undefined), '');
    for (const bad of ['red', '#FFF', '#12345G', '0EA5E9', '#0EA5E9FF', 'rgb(1,2,3)', '#0EA5E9;}body{x:y', 12]) {
      assert.strictEqual(colors.normaliseColor(bad), null, `refuses ${bad}`);
    }
  });

  await test('the footer form refuses a bad colour with 400 BAD_COLOR and saves nothing', async () => {
    await fresh();
    for (const bad of [{ primaryColor: 'blue' }, { secondaryColor: '#12' }, { primaryColor: '#0EA5E9', secondaryColor: 'url(x)' }]) {
      const { error } = await onSite(A, cms.setFooterConfig, bad);
      assert.ok(error, `refused ${JSON.stringify(bad)}`);
      assert.strictEqual(error.statusCode || error.status, 400);
      assert.strictEqual(error.code, 'BAD_COLOR');
    }
    assert.strictEqual(brokerRows.size, 0, 'nothing stored');
    assert.strictEqual(audits.length, 0);
  });

  await test("a broker's colours are its own: they reach neither another broker nor the platform", async () => {
    await fresh();
    const saved = await onSite(A, cms.setFooterConfig, { brand: 'Alpha', primaryColor: '#0ea5e9', secondaryColor: '#F97316' });
    assert.ifError(saved.error);
    assert.strictEqual(saved.body.primaryColor, '#0EA5E9', 'stored upper-case');
    assert.deepStrictEqual(await served(A), { primary: '#0EA5E9', secondary: '#F97316' });
    assert.deepStrictEqual(await served(B), NONE, 'Broker B keeps the default palette');
    assert.deepStrictEqual(await served(DEF), NONE, 'the platform keeps the default palette');
    assert.strictEqual(platformRows.size, 0, "nothing was written to the platform's settings");
    assert.strictEqual(audits[0].metadata.primaryColor, '#0EA5E9', 'the change is audited');
  });

  await test("the platform's colours never reach a broker", async () => {
    await fresh();
    await onSite(A, cms.setFooterConfig, { primaryColor: '#0EA5E9' });
    await onSite(DEF, cms.setFooterConfig, { primaryColor: '#112233', secondaryColor: '#445566' });
    assert.deepStrictEqual(await served(DEF), { primary: '#112233', secondary: '#445566' });
    assert.deepStrictEqual(await served(A), { primary: '#0EA5E9', secondary: '' }, 'A keeps its own; no platform accent');
    assert.deepStrictEqual(await served(B), NONE, 'B never sees the platform colours');
  });

  await test('a blank colour falls back to Tenant.branding (an invalid one is ignored); its own wins once set', async () => {
    await fresh();
    assert.deepStrictEqual(await served(C), { primary: '#FF0000', secondary: '' }, "the SUPER_ADMIN's colour applies; 'blue' does not");
    const form = await onSite(C, cms.getFooterConfig);
    assert.strictEqual(form.body.primaryColor, '', 'the form shows its own (none)…');
    assert.deepStrictEqual(form.body.inheritedColors, { primaryColor: '#FF0000', secondaryColor: '' }, '…and what is inherited');

    await onSite(C, cms.setFooterConfig, { secondaryColor: '#00AA00' });
    assert.deepStrictEqual(await served(C), { primary: '#FF0000', secondary: '#00AA00' }, 'each colour falls back on its own');
    await onSite(C, cms.setFooterConfig, { primaryColor: '#123456' });
    assert.deepStrictEqual(await served(C), { primary: '#123456', secondary: '#00AA00' });
    assert.deepStrictEqual(await served(B), NONE, "C's branding never reaches B");
    assert.deepStrictEqual(await served(DEF), NONE, "nor the platform");
  });

  await test('a save without colour fields keeps them; a blank one resets to the default', async () => {
    await fresh();
    await onSite(A, cms.setFooterConfig, { primaryColor: '#0EA5E9', secondaryColor: '#F97316' });
    await onSite(A, cms.setFooterConfig, { brand: 'Alpha Markets', tagline: 'Trade' });
    assert.deepStrictEqual(await served(A), { primary: '#0EA5E9', secondary: '#F97316' }, 'kept');
    await onSite(A, cms.setFooterConfig, { primaryColor: '' });
    assert.deepStrictEqual(await served(A), { primary: '', secondary: '#F97316' }, 'reset');
  });

  await test('an invalid colour already stored is never served', async () => {
    await fresh();
    brokerRows.set(`${A.id}|footer.config`, { brand: 'Alpha', primaryColor: 'javascript:alert(1)', secondaryColor: '#abcdef' });
    assert.deepStrictEqual(await served(A), { primary: '', secondary: '#ABCDEF' });
    const form = await onSite(A, cms.getFooterConfig);
    assert.strictEqual(form.body.primaryColor, '');
  });

  await test("the Brokers API takes '#RRGGBB' or blank for branding colours, and refuses the rest", async () => {
    const out = brokerFields({ branding: { primaryColor: '#0ea5e9', secondaryColor: '' } }, { creating: false });
    assert.deepStrictEqual([out.branding.primaryColor, out.branding.secondaryColor], ['#0EA5E9', '']);
    assert.throws(() => brokerFields({ branding: { primaryColor: 'teal' } }, { creating: false }), (e) => e.code === 'BAD_COLOR' && e.statusCode === 400);
  });

  console.log(results.join('\n'));
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
