/**
 * Phase 5b–5d — each broker runs its own book.
 *
 * Run:  node tests/tenantExecution.test.js   (local MongoDB, scratch DB; no network)
 *
 *   - routing: an order follows its ACCOUNT's broker's execution mode — also
 *     when it is routed from a worker (SL/TP, stop-out), outside any request;
 *   - A-book: a broker hedges only at its OWN LP account — refused without
 *     one, and its adapter sends its own key to its own account, never the
 *     platform's env keys;
 *   - account plans: fees and leverage come from the account's broker's plan.
 *
 * routeOrder runs for real against the scratch DB; only the last step (the
 * engine / the LP call) is replaced, to record where the order was sent.
 */
const assert = require('assert');
const mongoose = require('mongoose');

const SCRATCH = 'mongodb://127.0.0.1:27017/tenant_exec_scratch';

require('../src/models');
const Tenant = require('../src/models/Tenant');
const TenantLp = require('../src/models/TenantLp');
const AccountPlan = require('../src/models/AccountPlan');
const TradingAccount = require('../src/models/TradingAccount');
const Instrument = require('../src/models/Instrument');
const User = require('../src/models/User');
const tenantService = require('../src/services/tenantService');
const tenantLp = require('../src/services/tenantLp');
const accountFeeService = require('../src/services/accountFeeService');
const accountPlansService = require('../src/services/accountPlansService');
const internalExec = require('../src/services/internalExecution.service');
const lpExec = require('../src/services/lpExecution.service');
const { adapterForTenant } = require('../src/adapters/lp');
const { routeOrder } = require('../src/services/orderRouter.service');
const { runAsSystem, runWithTenant } = require('../src/context/tenantContext');

const results = [];
let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; results.push(`  ✓ ${name}`); }
  catch (err) { failed++; results.push(`  ✗ ${name}\n      ${err.message.split('\n')[0]}`); }
}

// The last step, recorded instead of executed.
const sent = [];
internalExec.execute = async (order) => { sent.push({ via: 'engine', routing: order.routing }); return order; };
lpExec.execute = async ({ order, account }) => { sent.push({ via: 'lp', tenantId: String(account.tenantId), lpProvider: account.lpProvider }); return order; };

let seq = 0;
(async () => {
  try {
    await mongoose.connect(SCRATCH, { serverSelectionTimeoutMS: 2000 });
  } catch (e) {
    console.log(`\n  SKIPPED — no local MongoDB (${e.message.slice(0, 60)})\n`);
    process.exit(0);
  }
  assert.strictEqual(mongoose.connection.db.databaseName, 'tenant_exec_scratch');
  await mongoose.connection.db.dropDatabase();
  tenantService.invalidate();
  const DEF = await tenantService.ensureDefaultTenant();
  const A = await Tenant.create({ code: 'ALPHA', name: 'Alpha' });
  const B = await Tenant.create({ code: 'BETA', name: 'Beta' });
  const inst = await Instrument.create({ symbol: 'BTCUSD', name: 'Bitcoin', baseCurrency: 'BTC', quoteCurrency: 'USD', category: 'CRYPTO', isActive: true, lastPrice: '50000' });
  await Instrument.create({ symbol: 'EURUSD', name: 'Euro', baseCurrency: 'EUR', quoteCurrency: 'USD', category: 'FOREX', isActive: true, lastPrice: '1.1' });

  const traderOf = async (tenantId) => {
    const u = await User.create({ email: `t${++seq}@x.test`, passwordHash: 'x', tenantId });
    const acct = await TradingAccount.create({ userId: u._id, accountNumber: `AC${seq}`, accountType: 'STANDARD', tenantId });
    return { u, acct };
  };
  const tP = await traderOf(DEF.id);
  const tA = await traderOf(A._id);
  const tB = await traderOf(B._id);
  const order = (t) => ({
    _id: new mongoose.Types.ObjectId(), accountId: t.acct._id, instrumentId: inst._id, symbol: 'BTCUSD',
    side: 'BUY', type: 'MARKET', quantity: '0.01', price: null, save: async () => {},
  });
  const route = (t) => routeOrder({ order: order(t), userId: t.u._id }).then(() => sent[sent.length - 1]);
  // The real write path — it also refreshes the settings cache.
  const setFor = (tenantId, key, value) => require('../src/services/systemSettings.service').setSetting(key, value, null, { tenantId: String(tenantId) });

  await setFor(A._id, 'routingMode', 'INTERNAL_MATCHING');

  await test("an order follows its account's broker's mode — from its request or from a worker", async () => {
    assert.strictEqual((await route(tP)).routing, 'B_BOOK', 'the platform: its own B-book, as before');
    assert.strictEqual((await route(tA)).routing, 'INTERNAL_MATCHING', "A's own choice");
    assert.strictEqual((await route(tB)).routing, 'B_BOOK', 'B, unset: the safe default');
    assert.strictEqual((await runAsSystem(() => route(tA))).routing, 'INTERNAL_MATCHING', 'a worker routing A\'s SL/TP');
    assert.strictEqual((await runWithTenant({ id: DEF.id, code: 'DEFAULT', isDefault: true }, () => route(tA))).routing, 'INTERNAL_MATCHING');
  });

  await test("A-book at a broker without its own LP account is refused — never the platform's keys", async () => {
    await setFor(A._id, 'routingMode', 'A_BOOK');
    await setFor(A._id, 'defaultLpProvider', 'OANDA');
    const before = sent.length;
    await assert.rejects(() => route(tA), (e) => e.code === 'LP_PROVIDER_NOT_CONFIGURED');
    assert.strictEqual(sent.length, before, 'nothing was sent anywhere');
  });

  await test('with its own account, its A-book goes to the LP as that broker', async () => {
    const key = await tenantLp.seal(String(A._id), 'OANDA', 'apiKey', 'alpha-oanda-key');
    await TenantLp.create({ tenantId: A._id, oanda: { apiKey: key.payload, apiKeyMasked: key.masked, accountId: 'ALPHA-ACC' } });
    tenantLp.invalidate();
    const r = await route(tA);
    assert.deepStrictEqual(r, { via: 'lp', tenantId: String(A._id), lpProvider: 'OANDA' });
  });

  await test("the adapter a broker gets sends ITS key to ITS account; the platform's keeps the env", async () => {
    process.env.OANDA_API_KEY = 'platform-oanda-key';
    process.env.OANDA_ACCOUNT_ID = 'PLATFORM-ACC';
    const calls = [];
    const realFetch = global.fetch;
    global.fetch = async (url, init) => {
      calls.push({ url: String(url), auth: init.headers.Authorization });
      return { ok: true, text: async () => JSON.stringify({ orderFillTransaction: { id: '1', price: '1.1', units: '1' } }) };
    };
    try {
      const args = { symbol: 'EURUSD', side: 'BUY', type: 'MARKET', quantity: '1' };
      await (await adapterForTenant('OANDA', A._id)).placeOrder(args);
      await (await adapterForTenant('OANDA', DEF.id)).placeOrder(args);
      await assert.rejects(() => adapterForTenant('OANDA', B._id), (e) => e.code === 'LP_PROVIDER_NOT_CONFIGURED');
      assert.ok(calls[0].url.includes('/v3/accounts/ALPHA-ACC/orders'), calls[0].url);
      assert.strictEqual(calls[0].auth, 'Bearer alpha-oanda-key');
      assert.ok(calls[1].url.includes('/v3/accounts/PLATFORM-ACC/orders'));
      assert.strictEqual(calls[1].auth, 'Bearer platform-oanda-key');
      assert.strictEqual(calls.length, 2, 'B never reached the network');
    } finally {
      global.fetch = realFetch;
      delete process.env.OANDA_API_KEY;
      delete process.env.OANDA_ACCOUNT_ID;
    }
  });

  await test("a broker's own LP secret is stored encrypted", async () => {
    const raw = await TenantLp.collection.findOne({ tenantId: A._id });
    assert.ok(raw.oanda.apiKey.startsWith('v1.') && !JSON.stringify(raw).includes('alpha-oanda-key'));
  });

  await test("fees and leverage: an account resolves its own broker's plan — also outside any request", async () => {
    await AccountPlan.create([
      { code: 'STANDARD', name: 'Standard', tenantId: DEF.id, maxLeverage: 100, minDeposit: 100 },
      { code: 'STANDARD', name: 'Standard', tenantId: A._id, maxLeverage: 30, minDeposit: 500 },
    ]);
    accountPlansService.invalidate();
    assert.strictEqual(await accountFeeService.getAccountMaxLeverage({ accountType: 'STANDARD', tenantId: A._id }), 30);
    assert.strictEqual(await accountFeeService.getMinDeposit({ accountType: 'STANDARD', tenantId: A._id }), 500);
    assert.strictEqual(await accountFeeService.getAccountMaxLeverage({ accountType: 'STANDARD', tenantId: DEF.id }), 100);
    assert.strictEqual(await accountFeeService.getAccountMaxLeverage({ accountType: 'STANDARD' }), 100, 'no tenant, no request: the platform');
    const inA = await runWithTenant({ id: String(A._id), code: 'ALPHA', isDefault: false },
      () => accountFeeService.getAccountMaxLeverage({ accountType: 'STANDARD' }));
    assert.strictEqual(inA, 30, "a request on A's site, account without a tenantId: A's");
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
