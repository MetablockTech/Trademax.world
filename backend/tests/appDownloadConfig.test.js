/**
 * The landing page's app download: the admin keeps several APK links and
 * ticks the ones the page shows — any number.
 *
 * Run:  node tests/appDownloadConfig.test.js
 *
 * No network, no database: the settings store and the audit log are
 * stubbed, and the handlers that run are the shipped ones.
 *
 *   GET  /api/cms/app-download                 public — the ticked links + their QRs, or null
 *   GET  /api/admin/cms/app-download-config    admin  — every link + which are shown
 *   PUT  /api/admin/cms/app-download-config    admin  — replace { links, activeIds }
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const QRCode = require('qrcode');

const SRC = path.join(__dirname, '../src');

/* ── Harness ─────────────────────────────────────────────────────────── */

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

/** Run a handler; capture what it sent, the headers it set and any error. */
const call = async (handler, body) => {
  let sent = null;
  let error = null;
  const headers = {};
  const req = { body, userId: 'admin1', user: { role: 'ADMIN' }, ip: '127.0.0.1', headers: {} };
  const res = {
    status() { return this; },
    set(k, v) { headers[k] = v; return this; },
    json(payload) { sent = payload; return this; },
  };
  await handler(req, res, (e) => { error = e; });
  return { sent, error, headers };
};

const KEY = 'app.download.config';
const reset = () => { store = new Map(); audits = []; };
const A = { id: 'a', label: 'Release 1.0.0', url: 'https://your-domain.com/apk/app-1.0.0.apk', version: '1.0.0' };
const B = { id: 'b', label: 'Release 1.1.0', url: 'https://github.com/x/y/releases/download/v1.1.0/app.apk', version: '1.1.0' };

(async () => {
  await test('nothing configured: the landing gets null, the admin an empty list', async () => {
    reset();
    const pub = await call(c.appDownload);
    assert.deepStrictEqual(pub.sent, { success: true, data: null });
    const adm = await call(c.getAppDownloadConfig);
    assert.deepStrictEqual(adm.sent.data, { links: [], activeIds: [] });
  });

  await test('two links, the second chosen: stored, audited, and only that one reaches the landing', async () => {
    reset();
    const put = await call(c.setAppDownloadConfig, { links: [A, B], activeIds: ['b'] });
    assert.strictEqual(put.error, null);
    assert.deepStrictEqual(put.sent.data, { links: [A, B], activeIds: ['b'] });
    assert.deepStrictEqual(store.get(KEY), { links: [A, B], activeIds: ['b'] });
    assert.strictEqual(audits.length, 1);
    assert.strictEqual(audits[0].action, 'CMS_APP_DOWNLOAD_UPDATE');
    assert.deepStrictEqual(audits[0].metadata, { count: 2, activeIds: ['b'] });

    const pub = await call(c.appDownload);
    assert.strictEqual(pub.sent.data.url, B.url);
    assert.strictEqual(pub.sent.data.version, '1.1.0');
    // One link shown: the admin's own name and the other links stay private.
    assert.deepStrictEqual(Object.keys(pub.sent.data).sort(), ['links', 'qr', 'url', 'version']);
    assert.strictEqual(pub.sent.data.links.length, 1);
    assert.deepStrictEqual(Object.keys(pub.sent.data.links[0]).sort(), ['qr', 'url', 'version']);
    assert.match(pub.headers['Cache-Control'], /max-age=60/);
  });

  await test('the QR is a PNG of exactly the chosen URL, and drawn once per URL', async () => {
    reset();
    await call(c.setAppDownloadConfig, { links: [A], activeIds: ['a'] });
    const first = (await call(c.appDownload)).sent.data.qr;
    const expected = await QRCode.toDataURL(A.url, {
      errorCorrectionLevel: 'M', margin: 1, width: 280, color: { dark: '#0F172A', light: '#FFFFFF' },
    });
    assert.ok(first.startsWith('data:image/png;base64,'));
    assert.strictEqual(first, expected);
    const again = (await call(c.appDownload)).sent.data.qr;
    assert.strictEqual(again, first);
  });

  await test('switching the shown link switches the landing, and none hides it', async () => {
    reset();
    await call(c.setAppDownloadConfig, { links: [A, B], activeIds: ['a'] });
    assert.strictEqual((await call(c.appDownload)).sent.data.url, A.url);
    await call(c.setAppDownloadConfig, { links: [A, B], activeIds: [] });
    assert.strictEqual((await call(c.appDownload)).sent.data, null);
    assert.deepStrictEqual((await call(c.getAppDownloadConfig)).sent.data.links, [A, B]);
  });

  await test('refused, and nothing stored: a link with no name, http://, javascript:, not a URL', async () => {
    for (const bad of [
      { ...A, label: '  ' },
      { ...A, url: 'http://your-domain.com/app.apk' },
      { ...A, url: 'javascript:alert(1)' },
      { ...A, url: 'app.apk' },
      { ...A, url: '' },
    ]) {
      reset();
      const r = await call(c.setAppDownloadConfig, { links: [bad], activeIds: ['a'] });
      assert.ok(r.error, `accepted ${JSON.stringify(bad)}`);
      assert.strictEqual(r.error.statusCode ?? r.error.status, 400);
      assert.strictEqual(r.error.code, 'VALIDATION_ERROR');
      assert.strictEqual(store.has(KEY), false);
      assert.strictEqual(audits.length, 0);
    }
  });

  await test('more than 20 links is refused', async () => {
    reset();
    const many = Array.from({ length: 21 }, (_, i) => ({ id: `l${i}`, label: `L${i}`, url: `https://x.example/${i}.apk` }));
    const r = await call(c.setAppDownloadConfig, { links: many, activeIds: ['l0'] });
    assert.ok(r.error);
    assert.strictEqual(store.has(KEY), false);
  });

  await test('an id naming no link shows none; duplicate ids are split', async () => {
    reset();
    const r1 = await call(c.setAppDownloadConfig, { links: [A], activeIds: ['zzz'] });
    assert.deepStrictEqual(r1.sent.data.activeIds, []);
    reset();
    const r2 = await call(c.setAppDownloadConfig, { links: [A, { ...B, id: 'a' }], activeIds: ['a'] });
    const ids = r2.sent.data.links.map((l) => l.id);
    assert.strictEqual(ids[0], 'a');
    assert.notStrictEqual(ids[1], 'a');
    assert.deepStrictEqual(r2.sent.data.activeIds, ['a']);
    assert.strictEqual((await call(c.appDownload)).sent.data.url, A.url);
  });

  await test('a bad link that reached the store some other way is never served', async () => {
    reset();
    store.set(KEY, { links: [{ ...A, url: 'javascript:alert(1)' }], activeIds: ['a'] });
    assert.strictEqual((await call(c.appDownload)).sent.data, null);
    assert.deepStrictEqual((await call(c.getAppDownloadConfig)).sent.data, { links: [], activeIds: [] });
  });

  await test("several ticked: every one reaches the landing, in the list's order, named, each with its own QR", async () => {
    reset();
    const C = { id: 'c', label: 'Terminal app', url: 'https://your-domain.com/apk/terminal.apk', version: '2.0.0' };
    const put = await call(c.setAppDownloadConfig, { links: [A, B, C], activeIds: ['c', 'a'] });
    assert.deepStrictEqual(put.sent.data.activeIds, ['a', 'c'], 'the list decides the order, not the ticking');
    const pub = (await call(c.appDownload)).sent.data;
    assert.deepStrictEqual(pub.links.map((l) => l.url), [A.url, C.url]);
    assert.deepStrictEqual(pub.links.map((l) => l.label), ['Release 1.0.0', 'Terminal app'], 'two or more on the page: named so a visitor can tell them apart');
    for (const l of pub.links) {
      // eslint-disable-next-line no-await-in-loop
      assert.strictEqual(l.qr, await QRCode.toDataURL(l.url, {
        errorCorrectionLevel: 'M', margin: 1, width: 280, color: { dark: '#0F172A', light: '#FFFFFF' },
      }));
    }
    assert.strictEqual(pub.url, A.url, 'the first is also where a one-link page reads it');
    assert.ok(!pub.links.some((l) => l.url === B.url), 'an unticked link is not sent');
  });

  await test('a tick listed twice shows the link once', async () => {
    reset();
    const r = await call(c.setAppDownloadConfig, { links: [A, B], activeIds: ['a', 'a', 'b'] });
    assert.deepStrictEqual(r.sent.data.activeIds, ['a', 'b']);
    assert.strictEqual((await call(c.appDownload)).sent.data.links.length, 2);
  });

  await test('a setting saved before several could be shown (activeId) still shows its link', async () => {
    reset();
    store.set(KEY, { links: [A, B], activeId: 'b' });
    assert.strictEqual((await call(c.appDownload)).sent.data.url, B.url);
    assert.deepStrictEqual((await call(c.getAppDownloadConfig)).sent.data.activeIds, ['b']);
  });

  await test('an admin page from before (sending activeId) still saves its choice', async () => {
    reset();
    const r = await call(c.setAppDownloadConfig, { links: [A, B], activeId: 'a' });
    assert.deepStrictEqual(r.sent.data.activeIds, ['a']);
    assert.deepStrictEqual(store.get(KEY), { links: [A, B], activeIds: ['a'] });
  });

  await test('wired: public route under /api/cms, admin routes under /cms (gated by the CMS module)', async () => {
    const cms = fs.readFileSync(path.join(SRC, 'routes/cms.js'), 'utf8');
    assert.match(cms, /router\.get\('\/app-download', pages\.appDownload\)/);
    const admin = fs.readFileSync(path.join(SRC, 'routes/admin.js'), 'utf8');
    assert.match(admin, /router\.get\('\/cms\/app-download-config', cmsPages\.getAppDownloadConfig\)/);
    assert.match(admin, /router\.put\('\/cms\/app-download-config', cmsPages\.setAppDownloadConfig\)/);
    const { adminPermissionForPath } = require(path.join(SRC, 'config/adminPermissions'));
    assert.strictEqual(adminPermissionForPath('/cms/app-download-config'), 'CMS');
  });

  console.log(results.join('\n'));
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
