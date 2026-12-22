/**
 * Multi-tenant Phase 1 — the foundation: Tenant, the request context, the
 * tenantScope plugin (stamping always; filtering only when enforced), host
 * resolution, the resolveTenant middleware and the DEFAULT backfill.
 *
 * Run:  node tests/tenantFoundation.test.js
 *
 * Needs a LOCAL MongoDB. It uses its own scratch database on 127.0.0.1 —
 * hardcoded, never MONGODB_URI — and drops it before and after. With no
 * local Mongo it says so and exits 0.
 */
process.env.NODE_ENV = 'test';
delete process.env.TENANCY_ENFORCE;
delete process.env.TENANCY_STRICT;

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const mongoose = require('mongoose');

const SCRATCH = 'mongodb://127.0.0.1:27017/tenant_scratch_test';

const modelsDir = path.join(__dirname, '../src/models');
for (const f of fs.readdirSync(modelsDir).filter((x) => x.endsWith('.js'))) require(path.join(modelsDir, f));
const Tenant = mongoose.model('Tenant');
const User = mongoose.model('User');
const Watchlist = mongoose.model('Watchlist');
const { WalletLedger } = require('../src/models/Wallet');
const tenantService = require('../src/services/tenantService');
const resolveTenant = require('../src/middleware/resolveTenant');
const { runWithTenant, runAsSystem, runAsPlatformConsole } = require('../src/context/tenantContext');

let passed = 0;
let failed = 0;
const results = [];
async function test(name, fn) {
  try { await fn(); passed++; results.push(`  ✓ ${name}`); }
  catch (err) { failed++; results.push(`  ✗ ${name}\n      ${err.message.split('\n')[0]}`); }
}

const id = (x) => String(x);
let seq = 0;
const newUser = (extra = {}) => User.create({ email: `u${++seq}@scratch.test`, passwordHash: 'x', ...extra });
const newList = (userId, name = `L${++seq}`) => Watchlist.create({ userId, name });
const enforce = (on) => { if (on) process.env.TENANCY_ENFORCE = 'true'; else delete process.env.TENANCY_ENFORCE; };

(async () => {
  try {
    await mongoose.connect(SCRATCH, { serverSelectionTimeoutMS: 2000 });
  } catch (e) {
    console.log(`\n  SKIPPED — no local MongoDB at 127.0.0.1:27017 (${e.message.slice(0, 60)})\n`);
    process.exit(0);
  }
  assert.strictEqual(mongoose.connection.db.databaseName, 'tenant_scratch_test');
  await mongoose.connection.db.dropDatabase();
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  tenantService.invalidate();

  /* ── Tenants ───────────────────────────────────────────────────────── */
  const DEF = await tenantService.ensureDefaultTenant();
  const A = await Tenant.create({ code: 'ALPHA', name: 'Alpha Securities', domains: ['WWW.Alpha-Trade.com', 'alpha-trade.com'] });
  const B = await Tenant.create({ code: 'BETA', name: 'Beta FX', domains: ['beta.example'] });
  const ctxA = { id: id(A._id), code: 'ALPHA', isDefault: false };
  const ctxB = { id: id(B._id), code: 'BETA', isDefault: false };
  const ctxDef = DEF;

  await test('DEFAULT is ensured once, however often boot runs', async () => {
    await tenantService.ensureDefaultTenant();
    await tenantService.ensureDefaultTenant();
    assert.strictEqual(await Tenant.countDocuments({ isDefault: true }), 1);
    assert.strictEqual(DEF.code, 'DEFAULT');
  });

  await test('a second default tenant, or two tenants on one host, are refused by the database', async () => {
    await assert.rejects(() => Tenant.create({ code: 'OTHER', name: 'x', isDefault: true }));
    await assert.rejects(() => Tenant.create({ code: 'GAMMA', name: 'x', domains: ['beta.example'] }));
    await Tenant.create({ code: 'NODOMAIN1', name: 'x' });
    await Tenant.create({ code: 'NODOMAIN2', name: 'x' }); // no domain yet is fine for many
  });

  /* ── Host resolution ───────────────────────────────────────────────── */
  await test('a host resolves to its tenant; case, port and www-as-listed do not matter', async () => {
    assert.strictEqual((await tenantService.resolveByHost('alpha-trade.com')).code, 'ALPHA');
    assert.strictEqual((await tenantService.resolveByHost('WWW.ALPHA-TRADE.COM:443')).code, 'ALPHA');
    assert.strictEqual((await tenantService.resolveByHost('beta.example')).code, 'BETA');
  });

  await test("any host no broker claims is DEFAULT — the platform's own domain, an IP, localhost", async () => {
    for (const h of ['your-domain.com', 'YOUR_SERVER_IP', 'localhost', '']) {
      assert.strictEqual((await tenantService.resolveByHost(h)).code, 'DEFAULT', h);
    }
  });

  await test('a suspended broker no longer answers on its domain', async () => {
    await Tenant.updateOne({ _id: B._id }, { status: 'SUSPENDED' });
    tenantService.invalidate();
    assert.strictEqual((await tenantService.resolveByHost('beta.example')).code, 'DEFAULT');
    await Tenant.updateOne({ _id: B._id }, { status: 'ACTIVE' });
    tenantService.invalidate();
  });

  /* ── Stamping ──────────────────────────────────────────────────────── */
  const userA = await runWithTenant(ctxA, () => newUser());
  const userB = await runWithTenant(ctxB, () => newUser());

  await test('a user registering on a broker domain belongs to that broker', async () => {
    assert.strictEqual(id(userA.tenantId), ctxA.id);
    assert.strictEqual(id(userB.tenantId), ctxB.id);
  });

  await test('a user created with no request at all is DEFAULT', async () => {
    const u = await newUser();
    assert.strictEqual(id(u.tenantId), DEF.id);
  });

  await test("a record is its owner's broker's, whoever writes it — a worker, or a SUPER_ADMIN on the platform domain", async () => {
    const fromWorker = await newList(userB._id); // no context
    assert.strictEqual(id(fromWorker.tenantId), ctxB.id);
    const fromPlatform = await runWithTenant(ctxDef, () => newList(userB._id));
    assert.strictEqual(id(fromPlatform.tenantId), ctxB.id);
    const fromSystem = await runAsSystem(() => newList(userA._id));
    assert.strictEqual(id(fromSystem.tenantId), ctxA.id);
  });

  await test('insertMany stamps every row; an explicit tenantId is kept', async () => {
    const rows = await Watchlist.insertMany([{ userId: userA._id, name: 'im1' }, { userId: userB._id, name: 'im2' }]);
    assert.deepStrictEqual(rows.map((r) => id(r.tenantId)), [ctxA.id, ctxB.id]);
    const kept = await Watchlist.create({ userId: userA._id, name: 'explicit', tenantId: B._id });
    assert.strictEqual(id(kept.tenantId), ctxB.id);
  });

  await test('an existing row with no tenantId is not re-stamped on save — the backfill does that', async () => {
    const res = await Watchlist.collection.insertOne({ userId: userA._id, name: 'legacy', items: [] });
    const doc = await Watchlist.findById(res.insertedId);
    doc.name = 'legacy2';
    await doc.save();
    const raw = await Watchlist.collection.findOne({ _id: res.insertedId });
    assert.strictEqual(raw.tenantId, undefined);
    await Watchlist.collection.deleteOne({ _id: res.insertedId });
  });

  /* ── Filtering ─────────────────────────────────────────────────────── */
  await test('Phase 1: with enforcement OFF, reads behave exactly as before (no tenant filter)', async () => {
    enforce(false);
    const seen = await runWithTenant(ctxA, () => Watchlist.find({}).lean());
    assert.ok(seen.some((w) => id(w.tenantId) === ctxB.id), 'B rows visible — nothing changed yet');
  });

  await test('enforced: a broker reads only its own rows — find, findById, count, distinct, aggregate', async () => {
    enforce(true);
    try {
      const bList = await Watchlist.findOne({ tenantId: B._id }).setOptions({ tenant: false }).lean();
      await runWithTenant(ctxA, async () => {
        const rows = await Watchlist.find({}).lean();
        assert.ok(rows.length > 0 && rows.every((w) => id(w.tenantId) === ctxA.id));
        assert.strictEqual(await Watchlist.findById(bList._id), null, "Broker A cannot fetch Broker B's row by id");
        assert.strictEqual(await Watchlist.countDocuments({ _id: bList._id }), 0);
        const owners = await Watchlist.distinct('userId');
        assert.deepStrictEqual(owners.map(id), [id(userA._id)]);
        const agg = await Watchlist.aggregate([{ $group: { _id: '$tenantId', n: { $sum: 1 } } }]);
        assert.deepStrictEqual(agg.map((g) => id(g._id)), [ctxA.id]);
      });
    } finally { enforce(false); }
  });

  await test("enforced: a broker cannot update or delete another broker's rows", async () => {
    enforce(true);
    try {
      const before = await Watchlist.countDocuments({ tenantId: B._id }).setOptions({ tenant: false });
      await runWithTenant(ctxA, async () => {
        const u = await Watchlist.updateMany({}, { $set: { name: 'hijacked' } });
        assert.ok(u.modifiedCount > 0);
        const d = await Watchlist.deleteMany({ tenantId: B._id });
        assert.strictEqual(d.deletedCount, 0);
      });
      const bRows = await Watchlist.find({ tenantId: B._id }).setOptions({ tenant: false }).lean();
      assert.strictEqual(bRows.length, before);
      assert.ok(bRows.every((w) => w.name !== 'hijacked'));
    } finally { enforce(false); }
  });

  await test('enforced: system work and an explicit opt-out still see every broker', async () => {
    enforce(true);
    try {
      const all = await runAsSystem(() => Watchlist.distinct('tenantId'));
      assert.ok(all.map(id).includes(ctxA.id) && all.map(id).includes(ctxB.id));
      const optOut = await runWithTenant(ctxA, () => Watchlist.distinct('tenantId').setOptions({ tenant: false }));
      assert.ok(optOut.map(id).includes(ctxB.id));
    } finally { enforce(false); }
  });

  /* ── Phase 4: upserts, a site's configuration, an immutable tenant ── */
  const RecommendedMarket = mongoose.model('RecommendedMarket');
  const tenantOf = async (Model, filter) => id((await Model.findOne(filter).setOptions({ tenant: false }).lean()).tenantId);

  await test("an upsert that inserts belongs to its owner's broker — a worker or the platform's admin opening a broker user's row", async () => {
    await Watchlist.findOneAndUpdate({ userId: userB._id, name: 'up-worker' }, { $set: { items: [] } }, { upsert: true });
    assert.strictEqual(await tenantOf(Watchlist, { name: 'up-worker' }), ctxB.id);
    await runAsPlatformConsole(() => Watchlist.updateOne({ userId: userA._id, name: 'up-console' }, { $set: { items: [] } }, { upsert: true }));
    assert.strictEqual(await tenantOf(Watchlist, { name: 'up-console' }), ctxA.id);
    await RecommendedMarket.updateOne({ symbol: 'XAUUSD' }, { $set: { sortOrder: 9 } }, { upsert: true });
    assert.strictEqual(await tenantOf(RecommendedMarket, { symbol: 'XAUUSD' }), DEF.id, 'no owner, no context → DEFAULT');
    enforce(true);
    try {
      await runWithTenant(ctxA, () => RecommendedMarket.findOneAndUpdate({ symbol: 'XAUUSD' }, { $set: { sortOrder: 1 } }, { upsert: true }));
      const xau = await RecommendedMarket.find({ symbol: 'XAUUSD' }).setOptions({ tenant: false }).lean();
      assert.deepStrictEqual(xau.map((r) => id(r.tenantId)).sort(), [DEF.id, ctxA.id].sort(), "inside a broker the upsert is the broker's own row, not the platform's");
    } finally { enforce(false); }
  });

  await test("a site's configuration on the platform's console is the platform's own; people and money stay cross-broker", async () => {
    await RecommendedMarket.create([{ symbol: 'EURUSD', tenantId: DEF.id }, { symbol: 'EURUSD', tenantId: A._id }]);
    enforce(true);
    try {
      const onConsole = await runAsPlatformConsole(() => RecommendedMarket.find({ symbol: 'EURUSD' }).lean());
      assert.deepStrictEqual(onConsole.map((r) => id(r.tenantId)), [DEF.id]);
      const inA = await runWithTenant(ctxA, () => RecommendedMarket.find({ symbol: 'EURUSD' }).lean());
      assert.deepStrictEqual(inA.map((r) => id(r.tenantId)), [ctxA.id]);
      const worker = await runAsSystem(() => RecommendedMarket.countDocuments({ symbol: 'EURUSD' }));
      assert.strictEqual(worker, 2, 'a worker still sees every broker');
      const people = await runAsPlatformConsole(() => Watchlist.distinct('tenantId'));
      assert.ok(people.map(id).includes(ctxA.id) && people.map(id).includes(ctxB.id), "the console still sees every broker's users' rows");
    } finally { enforce(false); }
  });

  await test("a lazy query handed to runAsUserTenant runs in the user's broker — even from the platform's console", async () => {
    const { Plan } = require('../src/models/Subscription');
    await Plan.create([{ code: 'FREE', name: 'Platform free', tenantId: DEF.id }, { code: 'FREE', name: 'Alpha free', tenantId: A._id }]);
    enforce(true);
    try {
      const fromWorker = await tenantService.runAsUserTenant(userA._id, () => Plan.findOne({ code: 'FREE' }).lean());
      assert.strictEqual(fromWorker.name, 'Alpha free');
      const fromConsole = await runAsPlatformConsole(() => tenantService.runAsUserTenant(userA._id, () => Plan.findOne({ code: 'FREE' }).lean()));
      assert.strictEqual(fromConsole.name, 'Alpha free');
      const consoleOwn = await runAsPlatformConsole(() => Plan.findOne({ code: 'FREE' }).lean());
      assert.strictEqual(consoleOwn.name, 'Platform free');
    } finally { enforce(false); }
  });

  await test("a row's broker cannot be changed by an update", async () => {
    const w = await newList(userA._id);
    await Watchlist.updateOne({ _id: w._id }, { $set: { tenantId: B._id, name: 'moved?' } });
    await Watchlist.findByIdAndUpdate(w._id, { tenantId: B._id });
    const raw = await Watchlist.collection.findOne({ _id: w._id });
    assert.strictEqual(id(raw.tenantId), ctxA.id);
    assert.strictEqual(raw.name, 'moved?', 'the rest of the update still applies');
  });

  await test('strict mode: a query with no context at all is an error, not a silent cross-tenant read', async () => {
    enforce(true);
    process.env.TENANCY_STRICT = 'true';
    try {
      await assert.rejects(() => Watchlist.find({}).exec(), /outside any tenant or system context/);
    } finally { enforce(false); delete process.env.TENANCY_STRICT; }
  });

  /* ── The middleware ────────────────────────────────────────────────── */
  await test('resolveTenant: a request on a broker domain runs — through every await — as that broker', async () => {
    const req = { hostname: 'alpha-trade.com' };
    let created;
    await new Promise((resolve, reject) => {
      resolveTenant(req, {}, async () => {
        try {
          await new Promise((r) => setTimeout(r, 5));
          created = await newUser(); // a registration on Alpha's site
          resolve();
        } catch (e) { reject(e); }
      });
    });
    assert.strictEqual(req.tenant.code, 'ALPHA');
    assert.strictEqual(id(created.tenantId), ctxA.id);
  });

  /* ── The matching engine's raw Trade insert ────────────────────────── */
  await test("the engine's write-behind Trade carries the order's tenantId (no middleware runs there)", async () => {
    const src = fs.readFileSync(path.join(__dirname, '../src/matching-engine/MatchingEngine.js'), 'utf8');
    const doc = src.slice(src.indexOf('const tradeDoc = {'), src.indexOf('};', src.indexOf('const tradeDoc = {')));
    assert.ok(doc.includes('tenantId: order.tenantId'));
  });

  /* ── The backfill ──────────────────────────────────────────────────── */
  await test('migrate-default-tenant: dry run writes nothing; --apply gives every orphan DEFAULT; a re-run is a no-op', async () => {
    const stamp = new Date('2020-01-01T00:00:00Z');
    const { insertedIds } = await WalletLedger.collection.insertMany([
      { userId: userA._id, amount: '1', updatedAt: stamp },
      { userId: userB._id, amount: '2', updatedAt: stamp },
    ]);
    await User.collection.insertOne({ email: 'legacy@scratch.test', passwordHash: 'x', updatedAt: stamp });
    const run = (...args) => execFileSync('node', [path.join(__dirname, '../scripts/migrate-default-tenant.js'), ...args], {
      env: { ...process.env, MONGODB_URI: SCRATCH }, encoding: 'utf8',
    });

    const dry = run();
    assert.match(dry, /DRY RUN/);
    assert.strictEqual(await WalletLedger.collection.countDocuments({ tenantId: null }), 2, 'dry run wrote nothing');

    const applied = run('--apply');
    assert.match(applied, /written 3 of 3/);
    const rows = await WalletLedger.collection.find({ _id: { $in: Object.values(insertedIds) } }).toArray();
    // Legacy rows go to DEFAULT (the backfill does not guess an owner's broker) …
    assert.ok(rows.every((r) => id(r.tenantId) === DEF.id));
    // … and their updatedAt is left alone.
    assert.ok(rows.every((r) => r.updatedAt.getTime() === stamp.getTime()));
    assert.strictEqual(await User.collection.countDocuments({ tenantId: null }), 0);

    assert.match(run('--apply'), /written 0 of 0/);
    assert.doesNotMatch(applied, /passwordHash|amount|@scratch/, 'prints names and counts only');
  });

  await test('--indexes: refused while a user lacks a tenant; then per-broker email replaces the platform-wide index', async () => {
    const users = User.collection;
    const run = (...args) => execFileSync('node', [path.join(__dirname, '../scripts/migrate-default-tenant.js'), ...args], {
      env: { ...process.env, MONGODB_URI: SCRATCH }, encoding: 'utf8',
    });
    // The production state before Phase 2: a platform-wide unique email index.
    await users.createIndex({ email: 1 }, { unique: true, name: 'email_1' });
    // A user from before the backfill: --indexes alone must refuse.
    await users.insertOne({ email: 'orphan@scratch.test', passwordHash: 'x' });
    assert.match(run('--indexes'), /--indexes refused: 1 users have no tenantId/);
    assert.ok((await users.indexes()).some((i) => i.name === 'email_1'), 'nothing dropped while refused');

    const out = run('--apply', '--indexes');
    assert.match(out, /per-broker email \/ phone indexes ensured/);
    assert.match(out, /users\.email_1: platform-wide unique — dropped/);
    const names = (await users.indexes()).map((i) => i.name);
    assert.ok(!names.includes('email_1'));
    assert.ok(names.includes('email_1_tenantId_1'));
    // The same address at two brokers is now allowed — and still once per broker.
    await runWithTenant(ctxA, () => newUser({ email: 'same@person.test' }));
    await runWithTenant(ctxB, () => newUser({ email: 'same@person.test' }));
    await assert.rejects(() => runWithTenant(ctxA, () => newUser({ email: 'same@person.test' })), /duplicate key/);
  });

  await mongoose.connection.db.dropDatabase();
  await mongoose.disconnect();
  console.log(results.join('\n'));
  console.log(`\n  ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch(async (e) => {
  console.error(e);
  try { await mongoose.disconnect(); } catch (_) { /* */ }
  process.exit(1);
});
