/**
 * Service times — the support reply, deposit-proof review and withdrawal
 * processing times the web and the app promise, now kept by the admin.
 *
 * Run:  node tests/serviceTimes.test.js
 *
 * No network, no database: the settings store and the audit log are
 * stubbed, and the handlers that run are the shipped ones.
 *
 *   GET  /api/cms/service-times                public — the three times
 *   GET  /api/admin/cms/service-times-config   admin  — in force, stored, defaults
 *   PUT  /api/admin/cms/service-times-config   admin  — set any of the three
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '../src');
const ROOT = path.join(__dirname, '../..');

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

let store = new Map();
let audits = [];
stub('services/systemSettings.service', {
  getSetting: async (key) => (store.has(key) ? JSON.parse(JSON.stringify(store.get(key))) : null),
  setSetting: async (key, value) => { store.set(key, JSON.parse(JSON.stringify(value))); },
});
stub('models', { AuditLog: { create: async (doc) => { audits.push(doc); } } });
stub('models/CmsPage', {});

const c = require(path.join(SRC, 'controllers/cmsPageController'));

const call = async (handler, body) => {
  let sent = null;
  let error = null;
  const headers = {};
  const req = { body, userId: 'admin1', user: { role: 'ADMIN' }, ip: '127.0.0.1', headers: {} };
  const res = {
    set: (k, v) => { headers[k] = v; return res; },
    status: () => res,
    json: (b) => { sent = b; return res; },
  };
  await new Promise((resolve) => {
    const next = (e) => { error = e || null; resolve(); };
    Promise.resolve(handler(req, res, next)).then(() => resolve(), (e) => { error = e; resolve(); });
  });
  return { body: sent && sent.data !== undefined ? sent.data : sent, error, headers };
};

const reset = () => { store = new Map(); audits = []; };
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

(async () => {
  await test('with nothing saved, the times are the ones the pages used to print', async () => {
    reset();
    const { body, headers } = await call(c.serviceTimes);
    assert.deepStrictEqual(body, { supportReply: '2–4 hours', depositReview: '1–24 hours', withdrawalProcessing: '1–24 hours' });
    assert.ok(/max-age=/.test(headers['Cache-Control']), 'public read is cacheable');
  });

  await test('the admin sets one; the others stay at their defaults; it is audited', async () => {
    reset();
    const { body } = await call(c.setServiceTimesConfig, { withdrawalProcessing: '  2 business days ' });
    assert.strictEqual(body.values.withdrawalProcessing, '2 business days');
    assert.strictEqual(body.values.supportReply, '2–4 hours');
    assert.strictEqual(audits.length, 1);
    assert.strictEqual(audits[0].action, 'CMS_SERVICE_TIMES_UPDATE');
    const pub = await call(c.serviceTimes);
    assert.strictEqual(pub.body.withdrawalProcessing, '2 business days');
  });

  await test('a blank field goes back to its default', async () => {
    reset();
    await call(c.setServiceTimesConfig, { supportReply: '1 hour' });
    await call(c.setServiceTimesConfig, { supportReply: '   ' });
    const { body } = await call(c.serviceTimes);
    assert.strictEqual(body.supportReply, '2–4 hours');
  });

  await test('too long is refused, and nothing is saved', async () => {
    reset();
    const { error } = await call(c.setServiceTimesConfig, { depositReview: 'x'.repeat(41) });
    assert.ok(error, 'refused');
    assert.strictEqual(error.statusCode || error.status, 400);
    assert.strictEqual(store.size, 0);
  });

  await test('the admin read carries the defaults the form shows as placeholders', async () => {
    reset();
    const { body } = await call(c.getServiceTimesConfig);
    assert.deepStrictEqual(body.defaults, c.SERVICE_TIMES_DEFAULTS);
    assert.deepStrictEqual(body.stored, {});
  });

  await test('routes: public under /api/cms, the admin pair under the CMS module', async () => {
    assert.ok(read('backend/src/routes/cms.js').includes("router.get('/service-times', pages.serviceTimes);"));
    const admin = read('backend/src/routes/admin.js');
    assert.ok(admin.includes("router.get('/cms/service-times-config', cmsPages.getServiceTimesConfig);"));
    assert.ok(admin.includes("router.put('/cms/service-times-config', cmsPages.setServiceTimesConfig);"));
    assert.ok(read('backend/src/config/adminPermissions.js').includes("apiPrefix: ['/cms']"), 'gated by the CMS module');
  });

  console.log(results.join('\n'));
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
