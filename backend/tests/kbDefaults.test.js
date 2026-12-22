/**
 * The knowledge base's starter articles live on the server, so the admin can
 * edit or remove them and every client reads one list.
 *
 * Run:  node tests/kbDefaults.test.js
 *
 * No network, no database: the settings store and the audit log are
 * stubbed, and the handlers that run are the shipped ones. The last check
 * scans the mobile app and the admin console for a hardcoded copy of the
 * starters, which would put them back out of the admin's reach.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '../src');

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
stub('services/systemSettings.service', {
  getSetting: async (key) => (store.has(key) ? JSON.parse(JSON.stringify(store.get(key))) : null),
  setSetting: async (key, value) => { store.set(key, JSON.parse(JSON.stringify(value))); },
});
stub('models', { AuditLog: { create: async () => {} } });
stub('models/CmsPage', {});

const c = require(path.join(SRC, 'controllers/cmsPageController'));

const call = async (handler, body) => {
  let sent = null;
  let error = null;
  const req = { body, userId: 'admin1', user: { role: 'ADMIN' }, ip: '127.0.0.1', headers: {} };
  const res = { status() { return this; }, set() { return this; }, json(p) { sent = p; return this; } };
  await handler(req, res, (e) => { error = e; });
  if (error) throw error;
  return sent.data;
};

// The seven starter articles the server seeds — the questions, in order.
// (The IB / referral-commissions one went with the Partner / IB program,
// which is switched off — backend/src/config/features.js.)
const STARTER_QUESTIONS = [
  'How long do withdrawals take?',
  'Why is my position showing in CLOSING status?',
  'How is margin calculated?',
  'What does Margin Call mean?',
  'KYC rejected — what to do?',
  'Why is BUY/SELL disabled in the order form?',
  'My chart shows "Loading…" forever',
];

(async () => {
  await test('never saved: users and the admin both see the seven starter articles', async () => {
    store = new Map();
    const pub = await call(c.knowledgeBase);
    assert.deepStrictEqual(pub.articles.map((a) => a.q), STARTER_QUESTIONS);
    assert.ok(pub.articles.every((a) => a.id.startsWith('kb-default-')));
    const adm = await call(c.getKnowledgeConfig);
    assert.deepStrictEqual(adm.articles, pub.articles);
  });

  await test('saved before the move (no seeded flag): starters first, then the saved ones', async () => {
    store = new Map([['kb.config', { articles: [{ id: 'mine', tag: 'Funds', q: 'Is INR supported?', a: 'Yes, via UPI and bank.' }] }]]);
    const pub = await call(c.knowledgeBase);
    assert.deepStrictEqual(pub.articles.map((a) => a.q), [...STARTER_QUESTIONS, 'Is INR supported?']);
  });

  await test('the first admin save is the whole list: a deleted starter stays deleted, an edited one changes', async () => {
    store = new Map();
    const shown = (await call(c.getKnowledgeConfig)).articles;
    const edited = shown
      .filter((a) => a.id !== 'kb-default-chart')
      .map((a) => (a.id === 'kb-default-margin' ? { ...a, a: 'margin = notional ÷ leverage.' } : a));
    await call(c.setKnowledgeConfig, { articles: edited });
    assert.strictEqual(store.get('kb.config').seeded, true);
    const after = (await call(c.knowledgeBase)).articles;
    assert.strictEqual(after.length, 6);
    assert.ok(!after.some((a) => a.id === 'kb-default-ib'), 'no IB / referral starter');
    assert.ok(!after.some((a) => a.id === 'kb-default-chart'));
    assert.strictEqual(after.find((a) => a.id === 'kb-default-margin').a, 'margin = notional ÷ leverage.');
  });

  await test('an admin can empty the knowledge base entirely', async () => {
    store = new Map();
    await call(c.setKnowledgeConfig, { articles: [] });
    assert.deepStrictEqual((await call(c.knowledgeBase)).articles, []);
  });

  await test('neither the app nor the admin console carries its own copy', async () => {
    const ROOT = path.join(__dirname, '../..');
    const sources = (dir, out = []) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { if (!['__tests__', 'node_modules'].includes(e.name)) sources(p, out); }
        else if (/\.(jsx?|tsx?)$/.test(e.name)) out.push(p);
      }
      return out;
    };
    const files = [...sources(path.join(ROOT, 'mobile/src')), ...sources(path.join(ROOT, 'admin/src'))];
    assert.ok(files.length > 50, `only ${files.length} source files found — the scan broke`);
    for (const file of files) {
      const src = fs.readFileSync(file, 'utf8');
      const rel = path.relative(ROOT, file);
      assert.ok(!src.includes('KB_ARTICLES'), `${rel} defines KB_ARTICLES`);
      // One question can be an input's placeholder (the admin editor's is);
      // two or more is a copy of the list.
      const copied = STARTER_QUESTIONS.filter((q) => src.includes(q));
      assert.ok(copied.length < 2, `${rel} hardcodes the starters: ${copied.join(' / ')}`);
    }
  });

  console.log(results.join('\n'));
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
