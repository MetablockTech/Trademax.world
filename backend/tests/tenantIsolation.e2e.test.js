/**
 * Multi-tenant Phase 2 — the owner's acceptance tests, over real HTTP.
 *
 * Run:  node tests/tenantIsolation.e2e.test.js
 *
 * Boots the real server on a LOCAL scratch database (hardcoded 127.0.0.1 —
 * never MONGODB_URI) with TENANCY_ENFORCE=true, then drives it the way the
 * console and the apps do: login, register and the admin APIs, each on a
 * broker's own domain via the Host header. Drops the database after. With no
 * local Mongo it says so and exits 0.
 *
 * Covers: create Broker A and B (1, 2) · a user under each (3, 4) · each
 * owner sees only its broker (5, 7) · Broker A cannot reach Broker B's user,
 * deposit or wallet (6) · SUPER_ADMIN sees both, and narrows with the broker
 * switch (8) · an existing platform user's login still works (12) · plus the
 * domain rules, the allow-list, email unique per broker and the admin cap.
 * Branding (9), per-broker markets (10) and order execution (11) are later
 * phases.
 */
const assert = require('assert');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');

const DB = 'tenant_e2e_scratch';
const SCRATCH = `mongodb://127.0.0.1:27017/${DB}`;
const PORT = 5798;
const E2E_ACCESS_SECRET = 'e2e-tenant-isolation-access-secret-not-for-production';
const PLATFORM = 'platform.test';
const A_HOST = 'alpha.test';
const B_HOST = 'beta.test';
const PW = 'Str0ng!Passw0rd';

function call(method, url, { host = PLATFORM, token, body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({
      host: '127.0.0.1', port: PORT, method, path: url,
      headers: {
        Host: host,
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
        ...headers,
      },
    }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(raw); } catch (_) { /* */ }
        resolve({ status: res.statusCode, json, raw, headers: res.headers });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}
const login = async (email, host) => {
  const r = await call('POST', '/api/auth/login', { host, body: { email, password: PW } });
  return { status: r.status, token: r.json?.data?.accessToken, code: r.json?.error?.code ?? r.json?.code };
};
const codeOf = (r) => r.json?.error?.code ?? r.json?.code;

let passed = 0;
let failed = 0;
const results = [];
async function test(name, fn) {
  try { await fn(); passed++; results.push(`  ✓ ${name}`); }
  catch (err) { failed++; results.push(`  ✗ ${name}\n      ${err.message.split('\n')[0]}`); }
}

(async () => {
  try {
    await mongoose.connect(SCRATCH, { serverSelectionTimeoutMS: 2000 });
  } catch (e) {
    console.log(`\n  SKIPPED — no local MongoDB at 127.0.0.1:27017 (${e.message.slice(0, 60)})\n`);
    process.exit(0);
  }
  assert.strictEqual(mongoose.connection.db.databaseName, DB);
  await mongoose.connection.db.dropDatabase();

  const server = spawn(process.execPath, [path.join(__dirname, '../src/server.js')], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      MONGODB_URI: SCRATCH, PORT: String(PORT), NODE_ENV: 'development',
      TENANCY_ENFORCE: 'true', ADMIN_REQUIRE_2FA: 'false', KYC_REQUIRED: 'false',
      // Never real email from a test server; the log is what the tests read.
      EMAIL_TRANSPORT: 'console', EMAIL_FROM: 'ForexMT5 <no-reply@platform.test>',
      // Known here so a test can mint the kind of token the server no longer does.
      JWT_ACCESS_SECRET: E2E_ACCESS_SECRET,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });
  const stop = async () => {
    server.kill();
    await mongoose.connection.db.dropDatabase().catch(() => {});
    await mongoose.disconnect().catch(() => {});
  };

  try {
    let up = false;
    for (let i = 0; i < 90 && !up; i++) {
      // eslint-disable-next-line no-await-in-loop
      await new Promise((r) => setTimeout(r, 500));
      // eslint-disable-next-line no-await-in-loop
      up = await call('GET', '/api/health').then((r) => r.status === 200).catch(() => false);
    }
    assert.ok(up, 'server did not come up');
    assert.ok(/Tenant enforcement ON/.test(log), 'enforcement should be on for a clean database');

    // The platform's own people: a SUPER_ADMIN and an ordinary user (DEFAULT).
    const Tenant = mongoose.model('Tenant', new mongoose.Schema({}, { strict: false }));
    const def = await Tenant.findOne({ isDefault: true }).lean();
    assert.ok(def, 'DEFAULT tenant created at boot');
    const users = mongoose.connection.db.collection('users');
    const hash = await bcrypt.hash(PW, 4);
    await users.insertMany([
      { email: 'root@platform.test', passwordHash: hash, role: 'SUPER_ADMIN', isActive: true, tenantId: def._id, createdAt: new Date() },
      { email: 'old.user@platform.test', passwordHash: hash, role: 'USER', isActive: true, tenantId: def._id, createdAt: new Date() },
    ]);

    const root = await login('root@platform.test', PLATFORM);
    assert.ok(root.token, `super admin login: ${root.status}`);

    /* ── 1, 2: brokers ─────────────────────────────────────────────── */
    let brokerA;
    let brokerB;
    await test('1–2. the SUPER_ADMIN creates Broker A and Broker B, each with its owner', async () => {
      const a = await call('POST', '/api/admin/tenants', {
        token: root.token,
        body: { code: 'ALPHA', name: 'Alpha Securities', domains: [A_HOST], limits: { maxAdmins: 1 }, owner: { email: 'owner@alpha.test', password: PW } },
      });
      const b = await call('POST', '/api/admin/tenants', {
        token: root.token,
        body: { code: 'BETA', name: 'Beta FX', domains: [B_HOST], owner: { email: 'owner@beta.test', password: PW } },
      });
      assert.strictEqual(a.status, 201, a.raw.slice(0, 200));
      assert.strictEqual(b.status, 201, b.raw.slice(0, 200));
      brokerA = a.json.data;
      brokerB = b.json.data;
      assert.strictEqual(brokerA.owner.email, 'owner@alpha.test');
    });

    await test('a domain already taken by a broker cannot be given to another', async () => {
      const r = await call('POST', '/api/admin/tenants', {
        token: root.token,
        body: { code: 'GAMMA', name: 'G', domains: [A_HOST], owner: { email: 'g@g.test', password: PW } },
      });
      assert.strictEqual(r.status, 409);
    });

    /* ── 3, 4: users register on their broker's own site ───────────── */
    let userA;
    let userB;
    await test("3–4. a user registering on a broker's domain belongs to that broker — the same email at both", async () => {
      const ra = await call('POST', '/api/auth/register', { host: A_HOST, body: { email: 'trader@mail.test', password: PW, firstName: 'Asha' } });
      const rb = await call('POST', '/api/auth/register', { host: B_HOST, body: { email: 'trader@mail.test', password: PW, firstName: 'Bala' } });
      assert.strictEqual(ra.status, 201, ra.raw.slice(0, 200));
      assert.strictEqual(rb.status, 201, rb.raw.slice(0, 200));
      userA = await users.findOne({ email: 'trader@mail.test', tenantId: new mongoose.Types.ObjectId(brokerA._id) });
      userB = await users.findOne({ email: 'trader@mail.test', tenantId: new mongoose.Types.ObjectId(brokerB._id) });
      assert.ok(userA && userB && String(userA._id) !== String(userB._id));
      const again = await call('POST', '/api/auth/register', { host: A_HOST, body: { email: 'trader@mail.test', password: PW } });
      assert.strictEqual(again.status, 409, 'but not twice at the same broker');
    });

    /* ── domain rules ──────────────────────────────────────────────── */
    let ownerA;
    let ownerB;
    await test("an owner signs in on its own broker's domain only; the SUPER_ADMIN on the platform's only", async () => {
      ownerA = await login('owner@alpha.test', A_HOST);
      ownerB = await login('owner@beta.test', B_HOST);
      assert.ok(ownerA.token && ownerB.token);
      assert.strictEqual((await login('owner@alpha.test', B_HOST)).status, 401);
      assert.strictEqual((await login('owner@alpha.test', PLATFORM)).status, 401);
      assert.strictEqual((await login('root@platform.test', A_HOST)).status, 401);
    });

    await test("a token from one broker is refused on another broker's domain", async () => {
      const r = await call('GET', '/api/admin/users', { host: B_HOST, token: ownerA.token });
      assert.strictEqual(r.status, 401);
      assert.strictEqual(codeOf(r), 'WRONG_BROKER');
    });

    /* ── 5, 7: each owner sees only its broker ─────────────────────── */
    const emailsIn = (r) => (r.raw.match(/[\w.+-]+@[\w.-]+/g) || []);
    await test('5. Broker A’s owner sees Broker A’s users only', async () => {
      const r = await call('GET', '/api/admin/users?limit=100', { host: A_HOST, token: ownerA.token });
      assert.strictEqual(r.status, 200, r.raw.slice(0, 200));
      assert.ok(r.raw.includes(String(userA._id)));
      assert.ok(!r.raw.includes(String(userB._id)));
      assert.ok(!emailsIn(r).includes('old.user@platform.test'));
    });

    await test('7. Broker B’s owner sees Broker B’s users only', async () => {
      const r = await call('GET', '/api/admin/users?limit=100', { host: B_HOST, token: ownerB.token });
      assert.strictEqual(r.status, 200);
      assert.ok(r.raw.includes(String(userB._id)));
      assert.ok(!r.raw.includes(String(userA._id)));
    });

    /* ── 6: no reaching across ─────────────────────────────────────── */
    await test("6. Broker A cannot open Broker B's user, deposit or wallet by id", async () => {
      const u = await call('GET', `/api/admin/users/${userB._id}`, { host: A_HOST, token: ownerA.token });
      assert.ok([403, 404].includes(u.status), `user: ${u.status}`);

      const deposits = mongoose.connection.db.collection('deposits');
      const { insertedId: depB } = await deposits.insertOne({
        userId: userB._id, tenantId: userB.tenantId, amount: '500', currency: 'USD', status: 'PENDING', method: 'UPI', createdAt: new Date(),
      });
      const list = await call('GET', '/api/admin/deposits', { host: A_HOST, token: ownerA.token });
      assert.strictEqual(list.status, 200, list.raw.slice(0, 200));
      assert.ok(!list.raw.includes(String(depB)), "B's deposit is not in A's list");
      const confirm = await call('POST', `/api/admin/deposits/${depB}/confirm`, { host: A_HOST, token: ownerA.token, body: {} });
      assert.ok([403, 404].includes(confirm.status), `confirm: ${confirm.status}`);
      assert.strictEqual((await deposits.findOne({ _id: depB })).status, 'PENDING', 'and it was not touched');
      const own = await call('GET', '/api/admin/deposits', { host: B_HOST, token: ownerB.token });
      assert.ok(own.raw.includes(String(depB)), 'B sees its own deposit');

      const adj = await call('POST', `/api/admin/users/${userB._id}/balance-adjustment`, {
        host: A_HOST, token: ownerA.token, body: { amount: 1000, type: 'CREDIT', reason: 'x' },
      });
      assert.ok([400, 403, 404].includes(adj.status), `balance adjustment across brokers: ${adj.status}`);
      const ledger = await mongoose.connection.db.collection('walletledgers').countDocuments({ userId: userB._id });
      assert.strictEqual(ledger, 0, "no money moved in B's books");
    });

    /* ── the allow-list ────────────────────────────────────────────── */
    await test('a broker owner cannot touch what every broker shares, nor see other brokers', async () => {
      for (const [m, u] of [
        ['GET', '/api/admin/execution/stats'],
        ['POST', '/api/admin/corporate-actions'],
        ['POST', '/api/instruments'],
        ['GET', '/api/admin/portfolio'],
        ['GET', '/api/admin/tenants'],
        ['PUT', '/api/hierarchy/admins/cap'],
      ]) {
        // eslint-disable-next-line no-await-in-loop
        const r = await call(m, u, { host: A_HOST, token: ownerA.token, body: {} });
        assert.strictEqual(r.status, 403, `${m} ${u}: ${r.status}`);
      }
    });

    /* ── its own staff, within its own cap ─────────────────────────── */
    await test('a broker owner creates its own admin — inside its broker, up to the cap the SUPER_ADMIN set', async () => {
      const one = await call('POST', '/api/hierarchy/admins', { host: A_HOST, token: ownerA.token, body: { email: 'admin1@alpha.test', password: PW } });
      assert.ok([200, 201].includes(one.status), one.raw.slice(0, 200));
      const made = await users.findOne({ email: 'admin1@alpha.test' });
      assert.strictEqual(String(made.tenantId), brokerA._id);
      assert.strictEqual(made.role, 'ADMIN');
      const two = await call('POST', '/api/hierarchy/admins', { host: A_HOST, token: ownerA.token, body: { email: 'admin2@alpha.test', password: PW } });
      assert.strictEqual(two.status, 409, `cap: ${two.status}`);
      const b1 = await call('POST', '/api/hierarchy/admins', { host: B_HOST, token: ownerB.token, body: { email: 'admin1@beta.test', password: PW } });
      assert.ok([200, 201].includes(b1.status), "A's cap is A's alone");
    });

    await test("a broker's ADMIN staff are held to its owner's list — never the shared catalogue, feeds or corporate actions", async () => {
      const admin1 = await login('admin1@alpha.test', A_HOST);
      assert.ok(admin1.token, `admin1 login: ${admin1.status}`);
      for (const [m, u] of [
        ['PUT', '/api/instruments/EURUSD'],
        ['DELETE', '/api/instruments/EURUSD'],
        ['POST', '/api/admin/instruments/EURUSD/disable'],
        ['POST', '/api/admin/corporate-actions'],
        ['POST', '/api/admin/data-feeds/force-switch'],
        ['GET', '/api/admin/execution/stats'],
      ]) {
        // eslint-disable-next-line no-await-in-loop
        const r = await call(m, u, { host: A_HOST, token: admin1.token, body: { isActive: false } });
        assert.strictEqual(codeOf(r), 'BROKER_ADMIN_FORBIDDEN', `${m} ${u}: ${r.status}`);
      }
      const inst = await mongoose.connection.db.collection('instruments').findOne({ symbol: 'EURUSD' });
      assert.ok(!inst || inst.isActive !== false, 'the shared instrument is untouched');
      const users = await call('GET', '/api/admin/users?limit=5', { host: A_HOST, token: admin1.token });
      assert.strictEqual(users.status, 200, "its own broker's pages still work");
      const wm = await call('GET', '/api/admin/withdrawal-methods', { host: A_HOST, token: ownerA.token });
      assert.strictEqual(wm.status, 200, 'the owner can list the payout methods it verifies');
    });

    await test("registration's auto-provisioned placeholders land in the user's own broker, not the platform's", async () => {
      const autos = await users.find({ autoCreated: true }).project({ tenantId: 1, role: 1 }).toArray();
      assert.ok(autos.length > 0, 'the engine ran');
      const brokers = new Set([brokerA._id, brokerB._id]);
      assert.ok(autos.every((u) => brokers.has(String(u.tenantId))), 'every placeholder belongs to a broker');
    });

    /* ── 8: the SUPER_ADMIN ────────────────────────────────────────── */
    await test("8. the SUPER_ADMIN's console is the platform's — a white-label's people are its own staff's to see", async () => {
      const reg = await call('POST', '/api/auth/register', { body: { email: 'pia@platform-user.test', password: PW, firstName: 'Pia' } });
      assert.strictEqual(reg.status, 201, reg.raw.slice(0, 200));
      const platformUser = await users.findOne({ email: 'pia@platform-user.test' });
      const mine = await call('GET', '/api/admin/users?limit=200', { token: root.token });
      assert.strictEqual(mine.status, 200);
      assert.ok(mine.raw.includes(String(platformUser._id)), "the platform's own user");
      assert.ok(!mine.raw.includes(String(userA._id)) && !mine.raw.includes(String(userB._id)), "no white-label's");
      const header = await call('GET', '/api/admin/users?limit=200', { token: root.token, headers: { 'X-Tenant-Id': brokerA._id } });
      assert.strictEqual(header.status, 200);
      assert.ok(!header.raw.includes(String(userA._id)), 'X-Tenant-Id switches nothing');
      const me = await call('GET', '/api/auth/me', { token: root.token });
      assert.strictEqual(me.status, 200, `the SUPER_ADMIN's own session, as the platform: ${me.status}`);
      const list = await call('GET', '/api/admin/tenants', { token: root.token });
      assert.deepStrictEqual(list.json.data.map((t) => t.code).sort(), ['ALPHA', 'BETA', 'DEFAULT']);
    });

    await test('a suspended broker’s people are signed out of its domain', async () => {
      await call('POST', `/api/admin/tenants/${brokerB._id}/status`, { token: root.token, body: { status: 'SUSPENDED' } });
      const r = await call('GET', '/api/admin/users', { host: B_HOST, token: ownerB.token });
      assert.strictEqual(r.status, 401);
      await call('POST', `/api/admin/tenants/${brokerB._id}/status`, { token: root.token, body: { status: 'ACTIVE' } });
    });

    /* ── Phase 3: each broker's own identity, content, settings, switches ── */
    await test("9. each site says who it is — a broker's name on its domain, the platform's elsewhere", async () => {
      const a = await call('GET', '/api/tenant/config', { host: A_HOST });
      const p = await call('GET', '/api/tenant/config', { host: PLATFORM });
      assert.strictEqual(a.json.data.name, 'Alpha Securities');
      assert.strictEqual(a.json.data.isDefault, false);
      assert.strictEqual(p.json.data.isDefault, true);
      const brand = await call('PUT', `/api/admin/tenants/${brokerA._id}`, {
        token: root.token, body: { branding: { logoUrl: 'https://alpha.test/logo.png', primaryColor: '#0EA5E9' } },
      });
      assert.strictEqual(brand.status, 200, brand.raw.slice(0, 200));
      const a2 = await call('GET', '/api/tenant/config', { host: A_HOST });
      const b2 = await call('GET', '/api/tenant/config', { host: B_HOST });
      assert.strictEqual(a2.json.data.branding.primaryColor, '#0EA5E9');
      assert.strictEqual(b2.json.data.branding.primaryColor, '', "B keeps its own (none)");
    });

    await test("a broker's footer and settings are its own — the platform's stay untouched", async () => {
      const put = await call('PUT', '/api/admin/cms/footer-config', { host: A_HOST, token: ownerA.token, body: { brand: 'Alpha Markets', address: 'Mumbai' } });
      assert.strictEqual(put.status, 200, put.raw.slice(0, 200));
      const fa = await call('GET', '/api/cms/footer-links', { host: A_HOST });
      const fb = await call('GET', '/api/cms/footer-links', { host: B_HOST });
      const fp = await call('GET', '/api/cms/footer-links', { host: PLATFORM });
      assert.strictEqual(fa.json.data.config.brand, 'Alpha Markets');
      assert.strictEqual(fb.json.data.config.brand, 'Beta FX', "B, unset, shows its own name — not the platform's");
      assert.notStrictEqual(fp.json.data.config.brand, 'Alpha Markets');
      assert.ok(!String(fb.json.data.config.address || '').includes('Chirala'), "never the platform's address");

      const before = (await call('GET', '/api/admin/system/settings', { token: root.token })).json.data.settings;
      const s = await call('PUT', '/api/admin/system/settings', {
        host: A_HOST, token: ownerA.token,
        body: { routingMode: 'INTERNAL_MATCHING', userTransfer: { enabled: false } },
      });
      assert.strictEqual(s.status, 200, s.raw.slice(0, 200));
      const mine = await call('GET', '/api/admin/system/settings', { host: A_HOST, token: ownerA.token });
      assert.strictEqual(mine.json.data.settings['userTransfer.enabled'], false);
      const after = (await call('GET', '/api/admin/system/settings', { token: root.token })).json.data.settings;
      assert.strictEqual(after.routingMode, before.routingMode, "a broker's save never moves the platform's execution mode");
      assert.strictEqual(after['userTransfer.enabled'], before['userTransfer.enabled'], "nor the platform's transfer switch");
    });

    await test('a broker publishes its own pages — the same slug at two brokers, each sees its own', async () => {
      for (const [host, token, title] of [[A_HOST, ownerA.token, 'About Alpha'], [B_HOST, ownerB.token, 'About Beta']]) {
        // eslint-disable-next-line no-await-in-loop
        const c = await call('POST', '/api/admin/cms/pages', { host, token, body: { title, slug: 'about-us', content: '<p>x</p>', status: 'PUBLISHED' } });
        assert.ok([200, 201].includes(c.status), c.raw.slice(0, 200));
      }
      const a = await call('GET', '/api/cms/pages/about-us', { host: A_HOST });
      const b = await call('GET', '/api/cms/pages/about-us', { host: B_HOST });
      assert.ok(a.raw.includes('About Alpha') && !a.raw.includes('About Beta'));
      assert.ok(b.raw.includes('About Beta') && !b.raw.includes('About Alpha'));
    });

    let traderA;
    let traderB;
    await test("10. a broker's switches hold on the server: crypto off — for that broker only (copy trading is off everywhere)", async () => {
      traderA = (await login('trader@mail.test', A_HOST)).token;
      traderB = (await login('trader@mail.test', B_HOST)).token;
      assert.ok(traderA && traderB);
      await mongoose.connection.db.collection('instruments').insertMany([
        { symbol: 'BTCUSD', name: 'Bitcoin', category: 'CRYPTO', isActive: true },
        { symbol: 'EURUSD', name: 'Euro', category: 'FOREX', isActive: true },
      ]);
      const off = await call('PUT', `/api/admin/tenants/${brokerA._id}`, {
        token: root.token, body: { features: { copyTrading: false }, enabledMarkets: ['FOREX', 'STOCK', 'INDEX', 'COMMODITY'] },
      });
      assert.strictEqual(off.status, 200);

      // Copy Trading (and the Partner / IB program) are switched off for the
      // whole platform (config/features): not mounted, so every broker gets a
      // plain 404 — A with its own copyTrading switch off, and B with it on.
      const ca = await call('GET', '/api/copy-trading/leaderboard', { host: A_HOST, token: traderA });
      const cb = await call('GET', '/api/copy-trading/leaderboard', { host: B_HOST, token: traderB });
      assert.strictEqual(ca.status, 404, 'copy trading is off platform-wide');
      assert.strictEqual(cb.status, 404, 'for every broker');
      const pa = await call('GET', '/api/partner/dashboard', { host: B_HOST, token: traderB });
      assert.strictEqual(pa.status, 404, 'the partner program is off platform-wide');

      const oa = await call('POST', '/api/trading/orders', { host: A_HOST, token: traderA, body: { symbol: 'BTCUSD', side: 'BUY', quantity: '0.01' } });
      const ob = await call('POST', '/api/trading/orders', { host: B_HOST, token: traderB, body: { symbol: 'BTCUSD', side: 'BUY', quantity: '0.01' } });
      assert.strictEqual(codeOf(oa), 'MARKET_DISABLED');
      assert.notStrictEqual(codeOf(ob), 'MARKET_DISABLED', 'B still trades crypto');

      const la = await call('GET', '/api/instruments', { host: A_HOST, token: traderA });
      const lb = await call('GET', '/api/instruments', { host: B_HOST, token: traderB });
      assert.ok(!la.raw.includes('BTCUSD') && la.raw.includes('EURUSD'), "A's list has no crypto");
      assert.ok(lb.raw.includes('BTCUSD'), "B's still does");
    });

    /* ── 3e: plans, recommended markets, alerts — each broker's own ── */
    const oid = (id) => new mongoose.Types.ObjectId(id);
    await test('every broker has its own plans — a new broker starts with the full set; an edit stays where it was made', async () => {
      const plans = mongoose.connection.db.collection('plans');
      const codesOf = async (t) => (await plans.find({ tenantId: t }).project({ code: 1 }).toArray()).map((p) => p.code).sort();
      const platformCodes = await codesOf(def._id);
      assert.ok(platformCodes.includes('FREE') && platformCodes.length >= 3, `platform plans: ${platformCodes}`);
      assert.deepStrictEqual(await codesOf(oid(brokerA._id)), platformCodes, 'A got the set at creation');
      assert.deepStrictEqual(await codesOf(oid(brokerB._id)), platformCodes);

      const listA = await call('GET', '/api/subscriptions/admin/plans', { host: A_HOST, token: ownerA.token });
      assert.strictEqual(listA.status, 200, listA.raw.slice(0, 200));
      assert.strictEqual(listA.json.data.length, platformCodes.length, "A's console lists A's plans only");
      assert.ok(listA.json.data.every((p) => String(p.tenantId) === brokerA._id));

      const premiumA = listA.json.data.find((p) => p.code !== 'FREE');
      const put = await call('PUT', `/api/subscriptions/admin/plans/${premiumA._id}`, {
        host: A_HOST, token: ownerA.token, body: { badge: 'Alpha pick', tenantId: brokerB._id },
      });
      assert.strictEqual(put.status, 200, put.raw.slice(0, 200));
      const rowA = await plans.findOne({ _id: oid(premiumA._id) });
      assert.strictEqual(rowA.badge, 'Alpha pick');
      assert.strictEqual(String(rowA.tenantId), brokerA._id, 'a tenantId in the body moves nothing');
      for (const t of [def._id, oid(brokerB._id)]) {
        // eslint-disable-next-line no-await-in-loop
        const same = await plans.findOne({ tenantId: t, code: premiumA.code });
        assert.notStrictEqual(same.badge, 'Alpha pick', "B's and the platform's plan untouched");
      }

      const bPlan = await plans.findOne({ tenantId: oid(brokerB._id), code: premiumA.code });
      const across = await call('PUT', `/api/subscriptions/admin/plans/${bPlan._id}`, { host: A_HOST, token: ownerA.token, body: { badge: 'x' } });
      assert.strictEqual(across.status, 404, "A cannot edit B's plan by id");

      const pub = await call('GET', '/api/subscriptions/plans', { host: B_HOST });
      assert.ok(!pub.raw.includes('Alpha pick'), "B's pricing page shows B's plans");
    });

    await test("recommended markets: each broker curates its own; a new broker starts from the platform's; a market it doesn't trade stays out", async () => {
      for (const symbol of ['EURUSD', 'BTCUSD']) {
        // eslint-disable-next-line no-await-in-loop
        const r = await call('POST', '/api/admin/recommended-markets', { token: root.token, body: { symbol } });
        assert.strictEqual(r.status, 201, r.raw.slice(0, 200));
      }
      const addA = await call('POST', '/api/admin/recommended-markets', { host: A_HOST, token: ownerA.token, body: { symbol: 'EURUSD' } });
      assert.strictEqual(addA.status, 201, `A adds its own EURUSD: ${addA.raw.slice(0, 200)}`);
      const cryptoA = await call('POST', '/api/admin/recommended-markets', { host: A_HOST, token: ownerA.token, body: { symbol: 'BTCUSD' } });
      assert.strictEqual(codeOf(cryptoA), 'MARKET_DISABLED', 'A has crypto off');

      const symbolsOn = async (host) => (await call('GET', '/api/instruments/recommended', { host })).json.data.map((r) => r.symbol);
      assert.deepStrictEqual(await symbolsOn(PLATFORM), ['EURUSD', 'BTCUSD']);
      assert.deepStrictEqual(await symbolsOn(A_HOST), ['EURUSD']);
      assert.deepStrictEqual(await symbolsOn(B_HOST), [], 'B, created before the platform curated, has its own (empty) list');

      const g = await call('POST', '/api/admin/tenants', {
        token: root.token,
        body: { code: 'GAMMA', name: 'Gamma', domains: ['gamma.test'], owner: { email: 'owner@gamma.test', password: PW } },
      });
      assert.strictEqual(g.status, 201, g.raw.slice(0, 200));
      assert.deepStrictEqual(await symbolsOn('gamma.test'), ['EURUSD', 'BTCUSD'], "a new broker starts with the platform's list");

      const platformRows = await mongoose.connection.db.collection('recommendedmarkets').find({ tenantId: def._id }).sort({ sortOrder: 1 }).toArray();
      const reorder = await call('PUT', '/api/admin/recommended-markets/reorder', {
        host: A_HOST, token: ownerA.token, body: { order: platformRows.map((r) => String(r._id)).reverse() },
      });
      assert.strictEqual(reorder.status, 200, reorder.raw.slice(0, 200));
      assert.deepStrictEqual(await symbolsOn(PLATFORM), ['EURUSD', 'BTCUSD'], "A's reorder cannot move the platform's rows");

      const rowA = (await call('GET', '/api/admin/recommended-markets', { host: A_HOST, token: ownerA.token })).json.data;
      assert.deepStrictEqual(rowA.map((r) => r.symbol), ['EURUSD'], "A's console lists A's own");
      const del = await call('DELETE', `/api/admin/recommended-markets/${rowA[0].id}`, { host: A_HOST, token: ownerA.token });
      assert.strictEqual(del.status, 200);
      assert.deepStrictEqual(await symbolsOn(A_HOST), []);
      assert.deepStrictEqual(await symbolsOn(PLATFORM), ['EURUSD', 'BTCUSD'], "the platform's list is untouched");
    });

    await test("global alerts and bell notifications reach the writer's broker only", async () => {
      const mk = await call('POST', '/api/alerts/admin', { host: A_HOST, token: ownerA.token, body: { title: 'Alpha maintenance', message: '<p>tonight</p>' } });
      assert.strictEqual(mk.status, 201, mk.raw.slice(0, 200));
      const plat = await call('POST', '/api/alerts/admin', { token: root.token, body: { title: 'Platform notice', message: '<p>hi</p>' } });
      assert.strictEqual(plat.status, 201, plat.raw.slice(0, 200));

      const oldUser = (await login('old.user@platform.test', PLATFORM)).token;
      const titles = async (host, token) => (await call('GET', '/api/alerts/pending', { host, token })).json.data.map((a) => a.title);
      assert.deepStrictEqual(await titles(A_HOST, traderA), ['Alpha maintenance']);
      assert.deepStrictEqual(await titles(B_HOST, traderB), []);
      assert.deepStrictEqual(await titles(PLATFORM, oldUser), ['Platform notice']);

      const listB = await call('GET', '/api/alerts/admin', { host: B_HOST, token: ownerB.token });
      assert.strictEqual(listB.status, 200, listB.raw.slice(0, 200));
      assert.ok(!listB.raw.includes('Alpha maintenance'), "B's console does not list A's alert");
      const across = await call('PUT', `/api/alerts/admin/${mk.json.data._id}`, { host: B_HOST, token: ownerB.token, body: { title: 'hijack' } });
      assert.strictEqual(across.status, 404);

      const notes = mongoose.connection.db.collection('notifications');
      const sentA = await call('POST', '/api/alerts/admin/notify', { host: A_HOST, token: ownerA.token, body: { title: 'Alpha bell', message: 'm', targetType: 'ALL' } });
      assert.strictEqual(sentA.status, 200, sentA.raw.slice(0, 200));
      const toA = await notes.find({ title: 'Alpha bell' }).project({ userId: 1, tenantId: 1 }).toArray();
      assert.ok(toA.length >= 1 && toA.every((n) => String(n.tenantId) === brokerA._id), 'only A users');
      assert.ok(toA.some((n) => String(n.userId) === String(userA._id)));

      const sentP = await call('POST', '/api/alerts/admin/notify', { token: root.token, body: { title: 'Platform bell', message: 'm', targetType: 'ALL' } });
      assert.strictEqual(sentP.status, 200, sentP.raw.slice(0, 200));
      const toP = await notes.find({ title: 'Platform bell' }).project({ tenantId: 1 }).toArray();
      assert.ok(toP.length >= 1 && toP.every((n) => String(n.tenantId) === String(def._id)), "the platform's bell rings for the platform's users, not every broker's");
    });

    /* ── Phase 4: each broker's own money ───────────────────────────── */
    const crypto = require('crypto');
    const db = mongoose.connection.db;
    const realAccountOf = (u) => db.collection('tradingaccounts').findOne({ userId: u._id, accountType: { $nin: ['DEMO', 'VIRTUAL'] } });

    await test("exchange rates and payment methods are each broker's own — a new broker starts with the platform's", async () => {
      const ok = (r) => assert.strictEqual(r.status, 200, r.raw.slice(0, 200));
      ok(await call('PUT', '/api/admin/fx/rates/INR', { token: root.token, body: { mode: 'MANUAL', depositRate: 90, withdrawalRate: 88 } }));
      ok(await call('PUT', '/api/admin/fx/payment-methods/UPI', { token: root.token, body: { supportedCurrencies: ['INR'] } }));
      ok(await call('PUT', '/api/admin/fx/rates/INR', { host: A_HOST, token: ownerA.token, body: { mode: 'MANUAL', depositRate: 95, withdrawalRate: 93 } }));
      ok(await call('PUT', '/api/admin/fx/payment-methods/UPI', { host: A_HOST, token: ownerA.token, body: { supportedCurrencies: ['INR'], depositFee: { percent: 1, fixed: 0 } } }));
      ok(await call('PUT', '/api/admin/fx/rates/INR', { token: root.token, body: { depositRate: 91 } }));

      const inr = await db.collection('exchangerates').find({ quoteCurrency: 'INR' }).toArray();
      const rateOf = (t) => inr.find((r) => String(r.tenantId) === String(t)).depositRate;
      assert.strictEqual(inr.length, 2, 'one row each — the platform console edited its own, not A\'s');
      assert.strictEqual(rateOf(def._id), 91);
      assert.strictEqual(rateOf(brokerA._id), 95);

      const listP = await call('GET', '/api/admin/fx/rates', { token: root.token });
      const listA = await call('GET', '/api/admin/fx/rates', { host: A_HOST, token: ownerA.token });
      assert.deepStrictEqual(listP.json.data.map((r) => r.depositRate), [91], "the platform's console lists the platform's rates");
      assert.deepStrictEqual(listA.json.data.map((r) => r.depositRate), [95]);

      const q = await call('POST', '/api/wallet/fx/quote', { host: A_HOST, token: traderA, body: { methodCode: 'UPI', currency: 'INR', amount: 9500, direction: 'DEPOSIT' } });
      assert.strictEqual(q.status, 200, q.raw.slice(0, 200));
      assert.strictEqual(q.json.data.rate, 95);
      assert.strictEqual(q.json.data.convertedAmount, 100);
      assert.strictEqual(q.json.data.netAmount, 99, "A's own 1% fee");
      const qB = await call('POST', '/api/wallet/fx/quote', { host: B_HOST, token: traderB, body: { methodCode: 'UPI', currency: 'INR', amount: 9500, direction: 'DEPOSIT' } });
      assert.notStrictEqual(qB.status, 200, 'B, created before the platform set rates, has none of its own — never A\'s or the platform\'s');

      const d = await call('POST', '/api/admin/tenants', {
        token: root.token, body: { code: 'DELTA', name: 'Delta', domains: ['delta.test'], owner: { email: 'owner@delta.test', password: PW } },
      });
      assert.strictEqual(d.status, 201, d.raw.slice(0, 200));
      const dRate = await db.collection('exchangerates').findOne({ quoteCurrency: 'INR', tenantId: oid(d.json.data._id) });
      const dUpi = await db.collection('paymentmethods').findOne({ code: 'UPI', tenantId: oid(d.json.data._id) });
      assert.strictEqual(dRate.depositRate, 91, "a new broker starts from the platform's rate");
      assert.ok(dUpi && dUpi.supportedCurrencies.includes('INR'));
    });

    const ASECRET = 'alpha-key-secret-0123456789';
    const AHOOK = 'alpha-webhook-secret-987654';
    const hmac = (secret, text) => crypto.createHmac('sha256', secret).update(text).digest('hex');
    await test("a broker's own Razorpay keys: stored encrypted, never shown back; its payments verify with its secret only", async () => {
      const g0 = await call('GET', '/api/admin/payment-gateway', { host: A_HOST, token: ownerA.token });
      assert.strictEqual(g0.status, 200, g0.raw.slice(0, 200));
      assert.strictEqual(g0.json.data.provider, 'none');
      assert.strictEqual(g0.json.data.webhookUrl, `https://${A_HOST}/api/webhooks/razorpay`);

      const put = await call('PUT', '/api/admin/payment-gateway', {
        host: A_HOST, token: ownerA.token,
        body: { provider: 'razorpay', razorpay: { keyId: 'rzp_test_AlphaKey123', keySecret: ASECRET, webhookSecret: AHOOK } },
      });
      assert.strictEqual(put.status, 200, put.raw.slice(0, 200));
      assert.ok(!put.raw.includes(ASECRET) && !put.raw.includes(AHOOK), 'no secret comes back');
      assert.strictEqual(put.json.data.razorpay.keySecretSet, true);
      const row = await db.collection('tenantgateways').findOne({ tenantId: oid(brokerA._id) });
      assert.ok(row.razorpay.keySecret.startsWith('v1.') && !JSON.stringify(row).includes(ASECRET), 'encrypted at rest');

      const pg = await call('GET', '/api/admin/payment-gateway', { token: root.token });
      assert.strictEqual(pg.json.data.site, 'platform');
      const pp = await call('PUT', '/api/admin/payment-gateway', { token: root.token, body: { provider: 'none' } });
      assert.strictEqual(codeOf(pp), 'PLATFORM_GATEWAY', "the platform's keys stay in the server env");
      const admin1 = await login('admin1@alpha.test', A_HOST);
      const ga = await call('GET', '/api/admin/payment-gateway', { host: A_HOST, token: admin1.token });
      assert.strictEqual(ga.status, 403, "only the broker's owner");
      const gb = await call('GET', '/api/admin/payment-gateway', { host: B_HOST, token: ownerB.token });
      assert.strictEqual(gb.json.data.provider, 'none', "B does not see A's");

      const acctA = await realAccountOf(userA);
      assert.ok(acctA, "A's trader has a live account");
      const deposits = db.collection('deposits');
      const pending = (ref, u, acct) => deposits.insertOne({
        userId: u._id, tenantId: u.tenantId, accountId: acct._id, currency: 'USD', amount: '100',
        method: 'RAZORPAY', txReference: ref, status: 'PENDING', createdAt: new Date(),
      });
      await pending('order_A1', userA, acctA);
      await pending('order_A2', userA, acctA);
      const forged = await call('POST', '/api/wallet/razorpay/verify', {
        host: A_HOST, token: traderA, body: { orderId: 'order_A1', paymentId: 'pay_A1', signature: hmac('someone-elses-secret', 'order_A1|pay_A1') },
      });
      assert.strictEqual(codeOf(forged), 'PAYMENT_VERIFY_FAILED');
      const good = await call('POST', '/api/wallet/razorpay/verify', {
        host: A_HOST, token: traderA, body: { orderId: 'order_A2', paymentId: 'pay_A2', signature: hmac(ASECRET, 'order_A2|pay_A2') },
      });
      assert.strictEqual(good.status, 200, good.raw.slice(0, 200));
      const credit = await db.collection('walletledgers').findOne({ dedupeKey: 'RAZORPAY:pay_A2' });
      assert.ok(credit && String(credit.tenantId) === brokerA._id, "credited, in A's books");

      await pending('order_A3', userA, acctA);
      const acctB = await realAccountOf(userB);
      await pending('order_B1', userB, acctB);
      const hook = (orderId, payId) => ({ event: 'payment.captured', payload: { payment: { entity: { id: payId, order_id: orderId } } } });
      const post = (host, body, secret) => call('POST', '/api/webhooks/razorpay', {
        host, body, headers: { 'x-razorpay-signature': hmac(secret, JSON.stringify(body)) },
      });
      assert.strictEqual((await post(A_HOST, hook('order_A3', 'pay_A3'), 'not-the-secret')).status, 401);
      assert.strictEqual((await post(A_HOST, hook('order_A3', 'pay_A3'), AHOOK)).status, 200);
      assert.strictEqual((await deposits.findOne({ txReference: 'order_A3' })).status, 'CONFIRMED');
      assert.strictEqual((await post(A_HOST, hook('order_B1', 'pay_B1'), AHOOK)).status, 200);
      assert.strictEqual((await deposits.findOne({ txReference: 'order_B1' })).status, 'PENDING', "A's secret cannot complete B's deposit");
      assert.strictEqual((await post(B_HOST, hook('order_B1', 'pay_B1'), AHOOK)).status, 503, 'B has no webhook secret of its own');
    });

    await test("a broker's money switches hold on the server: USDT and KYC off at A, the wallet off at B", async () => {
      const a = await call('PUT', `/api/admin/tenants/${brokerA._id}`, { token: root.token, body: { features: { copyTrading: false, usdt: false, kyc: false } } });
      const b = await call('PUT', `/api/admin/tenants/${brokerB._id}`, { token: root.token, body: { features: { wallet: false } } });
      assert.strictEqual(a.status, 200, a.raw.slice(0, 200));
      assert.strictEqual(b.status, 200, b.raw.slice(0, 200));
      const disabled = (r) => codeOf(r) === 'FEATURE_DISABLED';
      const tron = { type: 'CRYPTO', network: 'TRC20', walletAddress: 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE' };

      assert.ok(disabled(await call('POST', '/api/wallet/withdrawal-methods', { host: A_HOST, token: traderA, body: tron })), 'A: no crypto payout method');
      assert.ok(!disabled(await call('POST', '/api/wallet/withdrawal-methods', { host: B_HOST, token: traderB, body: tron })), 'B still has USDT');
      const detA = await call('GET', '/api/wallet/deposit-details', { host: A_HOST, token: traderA });
      assert.strictEqual(detA.json.data.CRYPTO.enabled, false, 'the apps stop offering it');
      const acctA = await realAccountOf(userA);
      const shot = 'data:image/png;base64,iVBORw0KGgo=';
      assert.ok(disabled(await call('POST', '/api/wallet/deposits', {
        host: A_HOST, token: traderA, body: { accountId: String(acctA._id), amount: 500, method: 'CRYPTO', currency: 'USDT', screenshot: shot },
      })), 'A: no USDT deposit');
      await call('PUT', '/api/admin/fx/payment-methods/USDT_TRC20', { host: A_HOST, token: ownerA.token, body: { supportedCurrencies: ['USDT'] } });
      const rails = await call('GET', '/api/wallet/fx/payment-methods?direction=DEPOSIT', { host: A_HOST, token: traderA });
      const codes = rails.json.data.map((m) => m.code);
      assert.ok(codes.includes('UPI') && !codes.includes('USDT_TRC20'), `A's rails: ${codes}`);

      assert.ok(disabled(await call('POST', '/api/user/kyc', { host: A_HOST, token: traderA, body: {} })), 'A takes no KYC documents');
      assert.ok(disabled(await call('POST', '/api/compliance/kyc/documents', { host: A_HOST, token: traderA, body: {} })), 'nor through the upload the apps use');
      assert.ok(!disabled(await call('POST', '/api/user/kyc', { host: B_HOST, token: traderB, body: {} })));

      const acctB = await realAccountOf(userB);
      assert.ok(disabled(await call('POST', '/api/wallet/deposits', {
        host: B_HOST, token: traderB, body: { accountId: String(acctB._id), amount: 1000, method: 'UPI', currency: 'INR', screenshot: shot },
      })), 'B: no deposits');
      assert.ok(disabled(await call('POST', '/api/wallet/withdrawals', { host: B_HOST, token: traderB, body: { accountId: String(acctB._id), amount: 10 } })), 'B: no withdrawals');
      assert.ok(disabled(await call('POST', '/api/bonus-wallet/withdraw', { host: B_HOST, token: traderB, body: { amount: 10 } })));
      assert.strictEqual((await call('GET', '/api/wallet/balances', { host: B_HOST, token: traderB })).status, 200, 'balances stay visible');
      assert.ok(!disabled(await call('POST', '/api/wallet/withdrawals', { host: A_HOST, token: traderA, body: { accountId: String(acctA._id), amount: 10 } })), "A's wallet is on");
    });

    await test("finance staff work inside their broker; the platform's console never promotes a broker's user", async () => {
      // A FINANCIAL_ADMIN sees its whole queue (a manager, only what is assigned to it).
      const fa = await call('POST', '/api/finance/staff', { host: A_HOST, token: ownerA.token, body: { email: 'fa@alpha.test', role: 'FINANCIAL_ADMIN', password: PW } });
      assert.strictEqual(fa.status, 201, fa.raw.slice(0, 200));
      const faLogin = await login('fa@alpha.test', A_HOST);
      const list = await call('GET', '/api/finance/deposits', { host: A_HOST, token: faLogin.token });
      assert.strictEqual(list.status, 200, list.raw.slice(0, 200));
      assert.ok(list.raw.includes('order_A1') && !list.raw.includes('order_B1'), "A's deposits only");

      const p = await call('POST', '/api/finance/staff', { token: root.token, body: { email: 'trader@mail.test', role: 'DEPOSIT_MANAGER', password: PW } });
      assert.strictEqual(p.status, 201, p.raw.slice(0, 200));
      const same = await users.find({ email: 'trader@mail.test' }).project({ role: 1, tenantId: 1 }).toArray();
      assert.strictEqual(same.length, 3, "a new platform account — A's and B's traders untouched");
      for (const t of [brokerA._id, brokerB._id]) {
        assert.strictEqual(same.find((u) => String(u.tenantId) === t).role, 'USER');
      }
      assert.strictEqual(same.find((u) => String(u.tenantId) === String(def._id)).role, 'DEPOSIT_MANAGER');
    });

    /* ── Phase 5: each broker runs its own book ─────────────────────── */
    await test("a broker sets its own execution mode; A-Book only with its own LP account, whose secret never comes back", async () => {
      const put = (body, host = A_HOST, token = ownerA.token) => call('PUT', '/api/admin/system/settings', { host, token, body });
      const im = await put({ routingMode: 'INTERNAL_MATCHING' });
      assert.strictEqual(im.status, 200, im.raw.slice(0, 200));
      const plat = await call('GET', '/api/admin/system/settings', { token: root.token });
      assert.strictEqual(plat.json.data.settings.routingMode, 'B_BOOK', "the platform's mode is untouched");
      assert.strictEqual(codeOf(await put({ routingMode: 'A_BOOK', defaultLpProvider: 'OANDA' })), 'LP_PROVIDER_NOT_CONFIGURED', 'no own LP yet');

      const lp = (body, host = A_HOST, token = ownerA.token) => call('PUT', '/api/admin/liquidity', { host, token, body });
      assert.strictEqual(codeOf(await lp({ oanda: { baseUrl: 'http://127.0.0.1:27017' } })), 'INVALID_BASE_URL', 'keys are never sent to an arbitrary host');
      const saved = await lp({ oanda: { apiKey: 'alpha-oanda-secret-key', accountId: '101-004-1', baseUrl: 'https://api-fxpractice.oanda.com' } });
      assert.strictEqual(saved.status, 200, saved.raw.slice(0, 200));
      assert.ok(!saved.raw.includes('alpha-oanda-secret-key'));
      const row = await db.collection('tenantlps').findOne({ tenantId: oid(brokerA._id) });
      assert.ok(row.oanda.apiKey.startsWith('v1.'), 'encrypted at rest');
      const st = await call('GET', '/api/admin/system/settings', { host: A_HOST, token: ownerA.token });
      assert.deepStrictEqual(st.json.data.lpProviders.map((p) => [p.provider, p.credentialed]), [['OANDA', true], ['BINANCE', false]], "A sees its own LP accounts, not the platform's");

      assert.strictEqual((await put({ routingMode: 'A_BOOK', defaultLpProvider: 'OANDA' })).status, 200);
      assert.strictEqual(codeOf(await lp({ oanda: null })), 'LP_IN_USE', 'the account its A-Book runs on cannot be pulled away');
      assert.strictEqual(codeOf(await call('PUT', '/api/admin/liquidity', { token: root.token, body: { oanda: null } })), 'PLATFORM_LP');
      const ov = await call('PATCH', `/api/admin/users/${userB._id}/risk-controls`, { host: B_HOST, token: ownerB.token, body: { routingMode: 'A_BOOK' } });
      assert.strictEqual(codeOf(ov), 'LP_PROVIDER_NOT_CONFIGURED', "B cannot send one client to an LP it does not have");
      assert.strictEqual((await put({ routingMode: 'B_BOOK' })).status, 200);
    });

    await test("account plans — fees and leverage — are each broker's own; a new broker starts with the platform's", async () => {
      const listA = await call('GET', '/api/account-plans/admin', { host: A_HOST, token: ownerA.token });
      assert.strictEqual(listA.status, 200, listA.raw.slice(0, 200));
      const stdA = listA.json.data.find((p) => p.code === 'STANDARD');
      assert.ok(stdA && String(stdA.tenantId) === brokerA._id, 'A got its own copy at creation');
      const upd = await call('PUT', `/api/account-plans/admin/${stdA._id}`, { host: A_HOST, token: ownerA.token, body: { maxLeverage: 30, tenantId: brokerB._id } });
      assert.strictEqual(upd.status, 200, upd.raw.slice(0, 200));
      const lev = async (host, token) => (await call('GET', '/api/account-plans', { host, token })).json.data.find((p) => p.code === 'STANDARD').maxLeverage;
      const oldUser = (await login('old.user@platform.test', PLATFORM)).token;
      assert.strictEqual(await lev(A_HOST, traderA), 30, "A's clients see A's terms");
      assert.notStrictEqual(await lev(B_HOST, traderB), 30, "B's plan untouched");
      assert.notStrictEqual(await lev(PLATFORM, oldUser), 30, "the platform's plan untouched");
      assert.strictEqual(String((await db.collection('accountplans').findOne({ _id: oid(stdA._id) })).tenantId), brokerA._id);
      const plat = await call('GET', '/api/account-plans/admin', { token: root.token });
      assert.ok(plat.json.data.every((p) => String(p.tenantId) === String(def._id)), "the platform's console lists the platform's plans");
    });

    await test("a broker's leverage window on an instrument is its own", async () => {
      const now = Date.now();
      const mk = await call('POST', '/api/admin/instruments/EURUSD/leverage-overrides', {
        host: A_HOST, token: ownerA.token,
        body: { leverage: 10, startAt: new Date(now - 60000).toISOString(), endAt: new Date(now + 3600000).toISOString(), reason: 'NFP' },
      });
      assert.strictEqual(mk.status, 201, mk.raw.slice(0, 200));
      const list = async (host, token) => (await call('GET', '/api/admin/instruments/EURUSD/leverage-overrides', { host, token })).raw;
      assert.ok((await list(A_HOST, ownerA.token)).includes('NFP'));
      assert.ok(!(await list(B_HOST, ownerB.token)).includes('NFP'), "B's clients keep their leverage");
      assert.ok(!(await list(PLATFORM, root.token)).includes('NFP'), "and the platform's");
      const cat = await call('POST', '/api/admin/instruments/EURUSD/disable', { host: A_HOST, token: ownerA.token, body: {} });
      assert.strictEqual(cat.status, 403, 'the catalogue itself stays the platform\'s');
    });

    /* ── Phase 6: the acceptance test still open, domains, email, CORS ── */
    await test("11. an order placed at Broker A belongs to Broker A — visible to A's staff only, not B's nor the platform's console", async () => {
      await call('PUT', `/api/admin/tenants/${brokerA._id}`, { token: root.token, body: { enabledMarkets: ['FOREX', 'CRYPTO', 'STOCK', 'INDEX', 'COMMODITY'] } });
      await db.collection('instruments').updateOne({ symbol: 'BTCUSD' }, {
        $set: { lastPrice: '50000', bid: '49990', ask: '50010', feedUpdatedAt: new Date(), baseCurrency: 'BTC', quoteCurrency: 'USD', tradingEnabled: true },
      });
      const acctA = await realAccountOf(userA);
      await db.collection('wallets').updateOne(
        { userId: userA._id, accountId: acctA._id, currency: 'USD' },
        { $set: { balance: '100000', locked: '0', tenantId: userA.tenantId } },
        { upsert: true },
      );
      const placed = await call('POST', '/api/trading/orders', {
        host: A_HOST, token: traderA,
        body: { accountId: String(acctA._id), symbol: 'BTCUSD', side: 'BUY', type: 'LIMIT', price: '40000', quantity: '0.01' },
      });
      assert.ok([200, 201].includes(placed.status), `placing: ${placed.status} ${placed.raw.slice(0, 300)}`);
      const row = await db.collection('orders').findOne({ userId: userA._id, symbol: 'BTCUSD' }, { sort: { createdAt: -1 } });
      assert.ok(row, 'the order exists');
      assert.strictEqual(String(row.tenantId), brokerA._id, 'it belongs to Broker A');
      const id = String(row._id);

      const seenIn = async (host, token) => {
        const out = [];
        for (const path of ['/api/order-management/pending', '/api/order-management/open', '/api/order-management/closed']) {
          // eslint-disable-next-line no-await-in-loop
          out.push((await call('GET', `${path}?limit=500`, { host, token })).raw);
        }
        return out.join('').includes(id);
      };
      assert.ok(await seenIn(A_HOST, ownerA.token), "A's owner sees it");
      assert.ok(!(await seenIn(B_HOST, ownerB.token)), "B's owner does not");
      assert.ok(!(await seenIn(PLATFORM, root.token)), "nor the SUPER_ADMIN — the platform's console");
      const mine = (await call('GET', '/api/trading/orders/open', { host: A_HOST, token: traderA })).raw;
      const theirs = (await call('GET', '/api/trading/orders/open', { host: B_HOST, token: traderB })).raw;
      assert.ok(mine.includes(id) && !theirs.includes(id), "in A's trader's list, not B's");
    });

    await test("no client sets the shared mark price: a limit waits on its side of the market (new, OCO, edit)", async () => {
      const markBefore = '50000';
      await db.collection('instruments').updateOne({ symbol: 'BTCUSD' }, { $set: { lastPrice: markBefore, feedUpdatedAt: new Date() } });
      const acctA = await realAccountOf(userA);
      const oco = await call('POST', '/api/trading/orders/oco', {
        host: A_HOST, token: traderA,
        body: { accountId: String(acctA._id), symbol: 'BTCUSD', side: 'BUY', quantity: '0.01', limitPrice: '1', stopPrice: '60000' },
      });
      assert.strictEqual(oco.status, 201, oco.raw.slice(0, 300));
      const leg = await db.collection('orders').findOne({ _id: oid(oco.json.data.limitOrder._id) });
      assert.strictEqual(leg.status, 'PENDING', 'a BUY limit at 1 waits for the market — it is not filled at 1');
      assert.strictEqual((await db.collection('instruments').findOne({ symbol: 'BTCUSD' })).lastPrice, markBefore, 'the shared mark is untouched');
      assert.strictEqual(await db.collection('positions').countDocuments({ userId: userA._id, symbol: 'BTCUSD', status: 'OPEN' }), 0);

      const wrong = await call('POST', '/api/trading/orders/oco', {
        host: A_HOST, token: traderA,
        body: { accountId: String(acctA._id), symbol: 'BTCUSD', side: 'SELL', quantity: '0.01', limitPrice: '1', stopPrice: '40000' },
      });
      assert.strictEqual(codeOf(wrong), 'LIMIT_INVALID', 'a SELL limit below the bid is refused');

      const resting = await db.collection('orders').findOne({ userId: userA._id, symbol: 'BTCUSD', type: 'LIMIT', price: '40000', status: 'PENDING' });
      const edit = await call('PUT', `/api/trading/orders/${resting._id}`, { host: A_HOST, token: traderA, body: { price: '1000000' } });
      assert.strictEqual(codeOf(edit), 'LIMIT_INVALID', 'nor can an edit move a BUY limit above the ask');
      assert.strictEqual((await db.collection('orders').findOne({ _id: resting._id })).price, '40000');
    });

    await test("a broker's emails carry its name and link to its own domain", async () => {
      const mark = log.length;
      const r = await call('POST', '/api/auth/password-reset/request', { host: A_HOST, body: { email: 'trader@mail.test' } });
      assert.strictEqual(r.status, 200, r.raw.slice(0, 200));
      await new Promise((ok) => setTimeout(ok, 1500));
      const mail = log.slice(mark);
      assert.ok(mail.includes(`https://${A_HOST}/reset-password?token=`), 'the link opens on the broker\'s domain');
      assert.ok(mail.includes('"Alpha Securities"'), "sent under the broker's name");
      assert.ok(!/localhost:\d+\/reset-password/.test(mail), "never the platform's url");
    });

    await test("the pages emailed links open are the backend's own, on the broker's domain", async () => {
      const home = await call('GET', '/', { host: A_HOST });
      assert.strictEqual(home.status, 200, home.raw.slice(0, 200));
      assert.ok(home.raw.includes('Alpha Securities') && home.raw.includes('mobile app'), 'the landing page carries the broker\'s name');
      const form = await call('GET', '/reset-password?token=abc', { host: A_HOST });
      assert.strictEqual(form.status, 200);
      assert.ok(form.raw.includes('<form method="post" action="/reset-password"') && form.raw.includes('value="abc"'));
      assert.ok(!/<script/i.test(form.raw), 'no scripts — the CSP stays strict');
      const bad = await call('GET', '/verify-email?token=nope', { host: A_HOST });
      assert.strictEqual(bad.status, 400);
      assert.ok(bad.raw.includes('This link is not valid'));
      const oldPage = await call('GET', '/wallet', { host: A_HOST });
      assert.strictEqual(oldPage.status, 404, 'an old web-client page');
      assert.ok(oldPage.raw.includes('mobile app'), 'gets the landing page, not a JSON error');
      // The Partner / IB program is off (config/features): an old referral
      // link gets the plain landing page — no code, no referral wording.
      const ref = await call('GET', '/register?ref=ABC123', { host: A_HOST });
      assert.strictEqual(ref.status, 404, 'an old referral link is just a page that is not there');
      assert.ok(ref.raw.includes('mobile app'), 'it gets the landing page');
      assert.ok(!ref.raw.includes('ABC123') && !/referral/i.test(ref.raw), 'no referral code shown');
      const share = await call('GET', '/watchlist?share=eyJ2IjoxfQ%3D%3D', { host: A_HOST });
      assert.ok(share.status === 200 && share.raw.includes('eyJ2IjoxfQ=='), 'shows the watchlist code to paste');
      const evil = await call('GET', '/watchlist?share=%3Cscript%3E', { host: A_HOST });
      assert.ok(!evil.raw.includes('<script>'), 'a junk code is never echoed');
      const api404 = await call('GET', '/api/no-such-thing', { host: A_HOST });
      assert.strictEqual(api404.status, 404);
      assert.ok(api404.json, 'the API keeps its JSON 404');
      // The platform's logo: on the platform's pages, never on a broker's.
      assert.ok(!home.raw.includes('/brand/trademaxpro-icon.png'), "a broker's landing page carries no platform logo");
      const pHome = await call('GET', '/', { host: PLATFORM });
      assert.ok(pHome.raw.includes('/brand/trademaxpro-icon.png'), "the platform's landing page shows its logo");
      const logo = await call('GET', '/brand/trademaxpro-icon.png', { host: PLATFORM });
      assert.strictEqual(logo.status, 200);
      assert.ok(/^image\/png/.test(logo.headers['content-type'] || ''), logo.headers['content-type']);
    });

    await test("the platform's footer brand is TradeMaxPro with its logo; a broker's is its own, without it", async () => {
      const p = await call('GET', '/api/cms/footer-links', { host: PLATFORM });
      assert.strictEqual(p.json?.data?.config?.brand, 'TradeMaxPro');
      assert.strictEqual(p.json?.data?.config?.logoUrl, '/brand/trademaxpro-icon.png');
      const a = await call('GET', '/api/cms/footer-links', { host: A_HOST });
      assert.notStrictEqual(a.json?.data?.config?.brand, 'TradeMaxPro');
      assert.ok(!a.json?.data?.config?.logoUrl, "a broker never inherits the platform's logo");
    });

    await test("CORS: a broker's own https domain is let in; an unknown origin is not", async () => {
      const ok = await call('GET', '/api/tenant/config', { host: A_HOST, headers: { Origin: `https://${A_HOST}` } });
      assert.strictEqual(ok.headers['access-control-allow-origin'], `https://${A_HOST}`);
      const no = await call('GET', '/api/tenant/config', { host: A_HOST, headers: { Origin: 'https://evil.test' } });
      assert.notStrictEqual(no.headers['access-control-allow-origin'], 'https://evil.test');
    });

    await test("'View As' is gone, and a View As token minted before is refused", async () => {
      const view = await call('POST', `/api/admin/impersonate/${userA._id}`, { token: root.token, body: {} });
      assert.strictEqual(view.status, 404, view.raw.slice(0, 200)); // no such route, even for the SUPER_ADMIN
      const byOwner = await call('POST', `/api/admin/impersonate/${userA._id}`, { host: A_HOST, token: ownerA.token, body: {} });
      assert.strictEqual(byOwner.status, 403, "off a broker owner's list too");
      const old = require('jsonwebtoken').sign(
        { sub: String(userA._id), role: 'USER', isImpersonation: true, readOnly: true, impersonatedBy: 'some-admin', sid: 'x' },
        E2E_ACCESS_SECRET,
        { expiresIn: '1h' }
      );
      const me = await call('GET', '/api/auth/me', { host: A_HOST, token: old });
      assert.strictEqual(me.status, 401, me.raw.slice(0, 200));
      assert.strictEqual(codeOf(me), 'IMPERSONATION_REMOVED');
    });

    await test("domain status is the SUPER_ADMIN's tool; a domain with no DNS says so", async () => {
      const st = await call('GET', `/api/admin/tenants/${brokerA._id}/domain-status`, { token: root.token });
      assert.strictEqual(st.status, 200, st.raw.slice(0, 200));
      const d = st.json.data.domains.find((x) => x.domain === A_HOST);
      assert.ok(d && d.https.servesThisBroker === false && d.dns.ips.length === 0);
      const byOwner = await call('GET', `/api/admin/tenants/${brokerA._id}/domain-status`, { host: A_HOST, token: ownerA.token });
      assert.strictEqual(byOwner.status, 403);
    });

    /* ── 12: nothing changes for the platform's own users ──────────── */
    await test('12. an existing platform user signs in and reads their profile exactly as before', async () => {
      const u = await login('old.user@platform.test', PLATFORM);
      assert.ok(u.token, `login: ${u.status}`);
      const me = await call('GET', '/api/auth/me', { token: u.token });
      assert.strictEqual(me.status, 200);
      assert.ok(me.raw.includes('old.user@platform.test'));
    });
  } finally {
    await stop();
  }

  console.log(results.join('\n'));
  console.log(`\n  ${passed} passed, ${failed} failed\n`);
  if (failed) console.log(log.split('\n').filter((l) => /error|Error|WARN/i.test(l)).slice(-15).join('\n'));
  process.exit(failed ? 1 : 0);
})().catch(async (e) => {
  console.error(e);
  try { await mongoose.disconnect(); } catch (_) { /* */ }
  process.exit(1);
});
