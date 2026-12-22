/**
 * Phase 6 review — a broker's client is charged ITS broker's close fee, also
 * when the close comes from the worker (SL/TP, stop-out) or the platform's
 * console.
 *
 * Run:  node tests/engineCloseFeeTenant.test.js   (local MongoDB, scratch DB)
 *
 * The engine settles a close with the account it reads through
 * _getAccountMeta, and the fee from accountFeeService.computeCloseFee, which
 * picks the plan of the account's broker (account.tenantId) — else the
 * request's broker, else the platform. _getAccountMeta selected only
 * 'baseCurrency accountType', so outside the client's own request (no
 * context) the fee came from the PLATFORM's plan.
 *
 * _getAccountMeta is LIFTED VERBATIM from MatchingEngine.js as shipped
 * (BEFORE_REV) and in the working tree; the fee is the real
 * accountFeeService.computeCloseFee. Same close, both versions, no context.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const mongoose = require('mongoose');

const SCRATCH = 'mongodb://127.0.0.1:27017/engine_fee_scratch';
const root = path.join(__dirname, '../..');
const BEFORE_REV = '103510b';
const ENGINE = 'backend/src/matching-engine/MatchingEngine.js';
const lf = (s) => s.replace(/\r\n/g, '\n');
const working = () => lf(fs.readFileSync(path.join(root, ENGINE), 'utf8'));
const shipped = () => lf(execFileSync('git', ['show', `${BEFORE_REV}:${ENGINE}`], { cwd: root, encoding: 'utf8' }));

require('../src/models');
const Tenant = require('../src/models/Tenant');
const AccountPlan = require('../src/models/AccountPlan');
const TradingAccount = require('../src/models/TradingAccount');
const tenantService = require('../src/services/tenantService');
const accountPlansService = require('../src/services/accountPlansService');
const accountFeeService = require('../src/services/accountFeeService');

/** The method's body, lifted from the source and bound to a minimal engine. */
function liftGetAccountMeta(src) {
  const start = src.indexOf('  async _getAccountMeta(accountId) {');
  assert.ok(start >= 0, '_getAccountMeta not found');
  const end = src.indexOf('\n  }\n', start);
  const method = src.slice(start, end + 4).replace('async _getAccountMeta(accountId)', 'async function _getAccountMeta(accountId)');
  // eslint-disable-next-line no-new-func
  const fn = new Function('TradingAccount', `return ${method.trim()};`)(TradingAccount);
  return fn.bind({ _acctCache: new Map(), _instrCacheMs: 50 });
}

const results = [];
let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; results.push(`  ✓ ${name}`); }
  catch (err) { failed++; results.push(`  ✗ ${name}\n      ${err.message.split('\n')[0]}`); }
}

(async () => {
  try {
    await mongoose.connect(SCRATCH, { serverSelectionTimeoutMS: 2000 });
  } catch (e) {
    console.log(`\n  SKIPPED — no local MongoDB (${e.message.slice(0, 60)})\n`);
    process.exit(0);
  }
  assert.strictEqual(mongoose.connection.db.databaseName, 'engine_fee_scratch');
  await mongoose.connection.db.dropDatabase();
  tenantService.invalidate();
  const DEF = await tenantService.ensureDefaultTenant();
  const B = await Tenant.create({ code: 'BETA', name: 'Beta' });

  // The platform charges 0.005% of value on STANDARD; broker B made its STANDARD free.
  await AccountPlan.create([
    { code: 'STANDARD', name: 'Standard', tenantId: DEF.id, feeKind: 'PCT_OF_VALUE', feeValue: 0.00005 },
    { code: 'STANDARD', name: 'Standard', tenantId: B._id, feeKind: 'PCT_OF_VALUE', feeValue: 0 },
  ]);
  accountPlansService.invalidate();
  const acct = await TradingAccount.create({
    userId: new mongoose.Types.ObjectId(), accountNumber: 'B-1', accountType: 'STANDARD', tenantId: B._id,
  });

  // A broker-B client's 2 BTC position closed at 50,000 by the worker: no context.
  const close = { instrument: { symbol: 'BTCUSD', category: 'CRYPTO' }, closeQty: '2', closePrice: '50000', closePnl: '100' };
  const feeWith = async (src) => {
    const meta = await liftGetAccountMeta(src)(acct._id);
    return Number(await accountFeeService.computeCloseFee({ account: meta, ...close }));
  };
  const before = await feeWith(shipped());
  const after = await feeWith(working());

  console.log('\n  Replay — worker closes a broker-B client\'s 2 BTCUSD at 50,000 (notional 100,000)');
  console.log('  ─────────────────────────────────────────────────────────────────────────────');
  console.log(`  platform STANDARD fee 0.005% · broker B STANDARD fee 0%`);
  console.log(`  BEFORE (${BEFORE_REV}): fee charged ${before}  (the platform's plan)`);
  console.log(`  AFTER  (fix):     fee charged ${after}  (broker B's plan)\n`);

  await test("BEFORE: the worker's close charged the platform's fee", async () => {
    assert.strictEqual(before, 5);
  });
  await test("AFTER: it charges the client's own broker's fee", async () => {
    assert.strictEqual(after, 0);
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
