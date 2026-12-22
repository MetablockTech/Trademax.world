/**
 * Phase 6 — fixes from the multi-agent isolation review, one test each.
 *
 * Run:  node tests/tenantReviewFixes.test.js   (local MongoDB, scratch DB)
 *
 * Every case is a path that worked from the broker's own request but went
 * wrong from a worker, the platform's console, or another broker's request.
 */
const assert = require('assert');
const mongoose = require('mongoose');

const SCRATCH = 'mongodb://127.0.0.1:27017/tenant_review_scratch';

require('../src/models');
const Tenant = require('../src/models/Tenant');
const User = require('../src/models/User');
const { Plan } = require('../src/models/Subscription');
const { Commission } = require('../src/models/Compliance');
const { Conversation, ChatMessage } = require('../src/models/Chat');
const { Deposit } = require('../src/models/index');
const MasterFeePeriod = require('../src/models/MasterFeePeriod');
const tenantService = require('../src/services/tenantService');
const { runWithTenant, runAsPlatformConsole, currentTenantId } = require('../src/context/tenantContext');

const results = [];
let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; results.push(`  ✓ ${name}`); }
  catch (err) { failed++; results.push(`  ✗ ${name}\n      ${err.message.split('\n')[0]}`); }
}
const enforce = (on) => { if (on) process.env.TENANCY_ENFORCE = 'true'; else delete process.env.TENANCY_ENFORCE; };
const raw = (Model, filter) => Model.collection.findOne(filter);

let seq = 0;
(async () => {
  try {
    await mongoose.connect(SCRATCH, { serverSelectionTimeoutMS: 2000 });
  } catch (e) {
    console.log(`\n  SKIPPED — no local MongoDB (${e.message.slice(0, 60)})\n`);
    process.exit(0);
  }
  assert.strictEqual(mongoose.connection.db.databaseName, 'tenant_review_scratch');
  await mongoose.connection.db.dropDatabase();
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  tenantService.invalidate();
  const DEF = await tenantService.ensureDefaultTenant();
  const A = await Tenant.create({ code: 'ALPHA', name: 'Alpha' });
  const B = await Tenant.create({ code: 'BETA', name: 'Beta' });
  const ctxA = { id: String(A._id), code: 'ALPHA', isDefault: false };
  const mkUser = (tenantId, extra = {}) => User.create({ email: `u${++seq}@x.test`, passwordHash: 'x', tenantId, ...extra });
  const userA = await mkUser(A._id);
  const userB = await mkUser(B._id);

  await test("a user's broker is found from inside ANOTHER broker's request — never cached as the platform", async () => {
    enforce(true);
    try {
      tenantService.invalidate();
      const seen = await runWithTenant(ctxA, () => tenantService.tenantIdForUser(userB._id));
      assert.strictEqual(seen, String(B._id));
      assert.strictEqual(await tenantService.tenantIdForUser(userB._id), String(B._id), 'and the cache holds B');
    } finally { enforce(false); }
  });

  await test("a commission is its referrer's broker's — from a worker or the platform's console", async () => {
    const referee = await mkUser(B._id);
    const fromWorker = await Commission.create({ referrerId: userB._id, refereeId: referee._id, level: 2, amount: '1' });
    const fromConsole = await runAsPlatformConsole(() => Commission.create({ referrerId: userB._id, refereeId: referee._id, level: 0, amount: '5' }));
    assert.strictEqual(String((await raw(Commission, { _id: fromWorker._id })).tenantId), String(B._id));
    assert.strictEqual(String((await raw(Commission, { _id: fromConsole._id })).tenantId), String(B._id));
  });

  await test("a rebuilt copy-fee period is its master's broker's (bulkWrite stamps nothing by itself)", async () => {
    const box = new mongoose.Types.ObjectId();
    const rel = new mongoose.Types.ObjectId();
    await mongoose.connection.db.collection('copyrelations').insertOne({ _id: rel, masterBoxId: box, tenantId: B._id });
    await mongoose.connection.db.collection('copytradeearnings').insertOne({
      masterId: userB._id, followerId: userA._id, relationId: rel, followerPositionId: new mongoose.Types.ObjectId(),
      feeAmountUsd: 12.5, createdAt: new Date(), tenantId: B._id,
    });
    await require('../src/services/copyFeePeriods.service').rebuild({ masterId: userB._id });
    const period = await raw(MasterFeePeriod, { boxId: box });
    assert.ok(period, 'the period was built');
    assert.strictEqual(String(period.tenantId), String(B._id));
  });

  await test("a partner's tier is computed in ITS broker, even from the platform's console", async () => {
    const systemSettings = require('../src/services/systemSettings.service');
    const real = systemSettings.getSetting;
    const asked = [];
    systemSettings.getSetting = async (key, opts) => {
      if (key === 'partner.volumeTiers') asked.push(currentTenantId());
      return real(key, opts);
    };
    try {
      await runAsPlatformConsole(() => require('../src/services/partnerService').getEffectiveTier(userB._id, { force: true }));
    } catch (_) { /* a partner with no referrals may throw later — the tiers were read first */ }
    finally { systemSettings.getSetting = real; }
    assert.ok(asked.length > 0, 'the tier table was read');
    assert.ok(asked.every((t) => t === String(B._id)), `read in: ${asked.join(', ')}`);
  });

  await test("an email shared by two brokers is refused on the platform's console — the admin must name the user", async () => {
    const resolveUserRef = require('../src/utils/resolveUserRef');
    const fn = resolveUserRef.resolveUserRef || resolveUserRef;
    await mkUser(DEF.id, { email: 'twin@x.test' });
    await mkUser(B._id, { email: 'twin@x.test' });
    await assert.rejects(() => runAsPlatformConsole(() => fn('twin@x.test')), (e) => e.code === 'USER_REF_AMBIGUOUS');
    enforce(true);
    try {
      const inB = await runWithTenant({ id: String(B._id), code: 'BETA', isDefault: false }, () => fn('twin@x.test'));
      assert.ok(inB && inB.email === 'twin@x.test', 'inside one broker the same email is unambiguous');
    } finally { enforce(false); }
  });

  await test("a deposit is reassigned only to a manager of its own broker", async () => {
    const { reassign } = require('../src/services/financeService');
    const mgrA = await mkUser(A._id, { role: 'DEPOSIT_MANAGER' });
    const mgrB = await mkUser(B._id, { role: 'DEPOSIT_MANAGER' });
    const dep = await Deposit.create({ userId: userA._id, accountId: new mongoose.Types.ObjectId(), currency: 'USD', amount: '10', status: 'PENDING' });
    await assert.rejects(() => runAsPlatformConsole(() => reassign('deposit', dep._id, mgrB._id, { _id: new mongoose.Types.ObjectId() })), (e) => e.code === 'BAD_MANAGER');
    const ok = await runAsPlatformConsole(() => reassign('deposit', dep._id, mgrA._id, { _id: new mongoose.Types.ObjectId() }));
    assert.strictEqual(String(ok.assignedOfficerId), String(mgrA._id));
  });

  await test("an instrument's daily volume cap counts the order's own broker — the same from the worker", async () => {
    const { getUsedDailyVolume } = require('../src/services/volumeLimitService');
    const orders = mongoose.connection.db.collection('orders');
    await orders.insertMany([
      { symbol: 'XAUUSD', side: 'BUY', status: 'FILLED', quantity: '70', filledQuantity: '70', createdAt: new Date(), tenantId: A._id },
      { symbol: 'XAUUSD', side: 'BUY', status: 'FILLED', quantity: '20', filledQuantity: '20', createdAt: new Date(), tenantId: B._id },
    ]);
    assert.strictEqual(await getUsedDailyVolume('XAUUSD', 'BUY', B._id), 20, "B's clients have used 20, not A's 70 too");
    assert.strictEqual(await getUsedDailyVolume('XAUUSD', 'BUY', A._id), 70);
  });

  await test("the boot's legacy GOLD clean-up retires the platform's GOLD only", async () => {
    await Plan.create([
      { code: 'GOLD', name: 'Platform gold', isActive: true, tenantId: DEF.id },
      { code: 'GOLD', name: 'Beta gold', isActive: true, tenantId: B._id },
    ]);
    await require('../src/services/planBootstrap').ensureDefaultPlans();
    assert.strictEqual((await raw(Plan, { code: 'GOLD', tenantId: new mongoose.Types.ObjectId(DEF.id) })).isActive, false);
    assert.strictEqual((await raw(Plan, { code: 'GOLD', tenantId: B._id })).isActive, true, "B's own GOLD stays on sale");
  });

  await test("a broker's staff cap counts claimed placeholders — claiming one past the cap is refused", async () => {
    await Tenant.updateOne({ _id: A._id }, { $set: { 'limits.maxAdmins': 1 } });
    tenantService.invalidate();
    const hierarchy = require('../src/services/hierarchyService');
    await mkUser(A._id, { role: 'ADMIN' }); // the one real admin A may have
    const placeholder = await mkUser(A._id, { role: 'ADMIN', autoCreated: true, loginEnabled: false });
    enforce(true);
    try {
      await assert.rejects(
        () => runWithTenant(ctxA, () => hierarchy.claimAutoCreated(placeholder._id, { password: 'Str0ng!Passw0rd' }, { actor: { _id: userA._id, role: 'BROKER_ADMIN' } })),
        (e) => e.code === 'CAP_REACHED',
      );
    } finally { enforce(false); }
  });

  await test("a SUPER_ADMIN's chat reply is filed under the client's broker", async () => {
    const chat = require('../src/services/chatService');
    const sa = await mkUser(null, { role: 'SUPER_ADMIN' });
    const conv = await Conversation.create({ userId: userB._id, tenantId: B._id });
    await runAsPlatformConsole(() => chat.sendMessage(conv._id, sa, { text: 'hello from support' }));
    const msg = await raw(ChatMessage, { conversationId: conv._id });
    assert.strictEqual(String(msg.tenantId), String(B._id));
  });

  await test("work for a SUSPENDED broker's user still runs in that broker — not unscoped", async () => {
    await Tenant.updateOne({ _id: B._id }, { $set: { status: 'SUSPENDED' } });
    tenantService.invalidate();
    const inside = await tenantService.runAsUserTenant(userB._id, async () => currentTenantId());
    assert.strictEqual(inside, String(B._id));
    await Tenant.updateOne({ _id: B._id }, { $set: { status: 'ACTIVE' } });
    tenantService.invalidate();
  });

  await test('a request whose site cannot be resolved is refused while brokers are isolated (503), not run unscoped', async () => {
    const resolveTenant = require('../src/middleware/resolveTenant');
    const realResolve = tenantService.resolveByHost;
    tenantService.resolveByHost = async () => { throw new Error('db timeout'); };
    enforce(true);
    try {
      let status = null;
      let nextCalled = false;
      const res = { status(s) { status = s; return this; }, json() { return this; } };
      await resolveTenant({ hostname: 'alpha.test' }, res, () => { nextCalled = true; });
      assert.strictEqual(status, 503);
      assert.strictEqual(nextCalled, false);
    } finally {
      tenantService.resolveByHost = realResolve;
      enforce(false);
    }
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
