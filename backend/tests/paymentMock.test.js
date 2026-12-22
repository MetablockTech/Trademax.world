/**
 * Phase 0 / #1 — a made-up Razorpay payment must not credit real money.
 *
 * Run:  node tests/paymentMock.test.js
 *
 * No network, no database.
 *
 * paymentService fell back to a "mock" provider whenever PAYMENT_PROVIDER or
 * the Razorpay credentials were missing — in production too (the backend
 * Dockerfile sets NODE_ENV=production) — and mock's verifyPayment accepts
 * ANY orderId / paymentId / signature. POST /wallet/razorpay/verify then
 * credited the deposit to a real trading account.
 *
 * The service is loaded from source — the shipped one (commit de5e6d6) and the
 * working tree — and the verify handler is LIFTED VERBATIM from
 * walletController.js, then both replay the same forged verify call
 * against an in-memory ledger.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '../..');
// The last commit before the Phase 0 fix — the code as it was shipped.
const BEFORE_REV = 'de5e6d6';
const lf = (s) => s.replace(/\r\n/g, '\n');
const working = (rel) => lf(fs.readFileSync(path.join(root, rel), 'utf8'));
const shipped = (rel) => lf(execFileSync('git', ['show', `${BEFORE_REV}:${rel}`], { cwd: root, encoding: 'utf8' }));
const SERVICE = 'backend/src/services/paymentService.js';
const CONTROLLER = 'backend/src/controllers/walletController.js';

const ENV_KEYS = ['NODE_ENV', 'PAYMENT_PROVIDER', 'RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET'];
function withEnv(env) {
  for (const k of ENV_KEYS) {
    if (env[k] === undefined) delete process.env[k];
    else process.env[k] = env[k];
  }
}

/** The service module, evaluated from `src` with the real require, then init()'d. */
function loadService(src, env) {
  withEnv(env);
  const mod = { exports: {} };
  const silent = { log: () => {}, warn: () => {}, error: () => {} };
  // eslint-disable-next-line no-new-func
  new Function('require', 'module', 'exports', 'process', 'console', src)(
    (id) => require(id === 'razorpay' ? path.join(__dirname, '../node_modules/razorpay') : id),
    mod, mod.exports, process, silent,
  );
  mod.exports.init();
  return mod.exports;
}

function sliceHandler(src, name) {
  const start = src.indexOf(`const ${name} = asyncHandler(`);
  assert.ok(start >= 0, `${name} moved`);
  const end = src.indexOf('\n});\n', start);
  return src.slice(start, end + 4);
}

class AppError extends Error {
  constructor(message, statusCode = 400, code) { super(message); this.statusCode = statusCode; this.code = code; }
}

/**
 * A PENDING Razorpay deposit (what createRazorpayOrder writes), then the
 * attacker's verify call with a made-up paymentId and signature.
 */
async function forge(controllerSrc, paymentService) {
  let balance = 0;
  const dep = {
    _id: 'dep1', userId: 'u1', accountId: 'live1', currency: 'INR', amount: '50000',
    txReference: 'mock_1700000000000_abc1234', status: 'PENDING',
    save: async () => {},
  };
  const Deposit = { findOne: async (q) => (q.txReference === dep.txReference && q.userId === dep.userId ? dep : null) };
  const walletService = { credit: async ({ amount }) => { balance += Number(amount); } };
  // Since Phase 4 the handler asks services/paymentGateway for the user's
  // broker's gateway; a platform user's is paymentService itself.
  const paymentGateway = { forUser: async () => paymentService };
  // eslint-disable-next-line no-new-func
  const verify = new Function(
    'asyncHandler', 'AppError', 'sendSuccess', 'Deposit', 'paymentService', 'paymentGateway', 'walletService', 'WALLET_TX_TYPE', 'require',
    `${sliceHandler(controllerSrc, 'verifyRazorpayPayment')}\nreturn verifyRazorpayPayment;`,
  )(
    (fn) => fn, AppError, () => {}, Deposit, paymentService, paymentGateway, walletService, { DEPOSIT: 'DEPOSIT' },
    () => ({ handleFirstQualifyingDeposit: async () => {} }),
  );
  let refused = null;
  try {
    await verify({ userId: 'u1', body: { orderId: dep.txReference, paymentId: 'pay_madeup', signature: 'not-a-signature' } }, {});
  } catch (e) { refused = { status: e.statusCode, code: e.code }; }
  return { balance, depositStatus: dep.status, refused };
}

let passed = 0;
let failed = 0;
const results = [];
async function test(name, fn) {
  try { await fn(); passed++; results.push(`  ✓ ${name}`); }
  catch (err) { failed++; results.push(`  ✗ ${name}\n      ${err.message.split('\n')[0]}`); }
}

(async () => {
  const ORIGINAL = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  // A production server that is missing PAYMENT_PROVIDER — or has it set to
  // razorpay with no keys.
  const PROD_UNSET = { NODE_ENV: 'production' };
  const PROD_NO_KEYS = { NODE_ENV: 'production', PAYMENT_PROVIDER: 'razorpay' };

  const beforeSvc = loadService(shipped(SERVICE), PROD_UNSET);
  const before = await forge(shipped(CONTROLLER), beforeSvc);
  const afterSvc = loadService(working(SERVICE), PROD_UNSET);
  const after = await forge(working(CONTROLLER), afterSvc);

  console.log('\n  Replay — production, PAYMENT_PROVIDER unset; a forged verify for a 50,000 INR deposit');
  console.log('  ─────────────────────────────────────────────────────────────────────────────────────');
  console.log(`  BEFORE (de5e6d6):  provider ${beforeSvc.getProvider()}  credited ${before.balance}  deposit ${before.depositStatus}`);
  console.log(`  AFTER  (fix):   provider ${afterSvc.getProvider()}  credited ${after.balance}  deposit ${after.depositStatus}`);
  console.log('');

  await test('BEFORE: the shipped code credits a forged payment in production', async () => {
    assert.strictEqual(beforeSvc.getProvider(), 'mock');
    assert.strictEqual(before.balance, 50000);
    assert.strictEqual(before.depositStatus, 'COMPLETED');
  });

  await test('AFTER: production with no provider is OFF — the forged verify credits nothing', async () => {
    assert.strictEqual(afterSvc.getProvider(), 'none');
    assert.strictEqual(afterSvc.isEnabled(), false);
    assert.strictEqual(after.balance, 0);
    assert.strictEqual(after.depositStatus, 'REJECTED');
    assert.deepStrictEqual(after.refused, { status: 400, code: 'PAYMENT_VERIFY_FAILED' });
  });

  await test('AFTER: razorpay with missing keys, and an explicit mock, are both OFF in production', async () => {
    assert.strictEqual(loadService(working(SERVICE), PROD_NO_KEYS).getProvider(), 'none');
    assert.strictEqual(loadService(working(SERVICE), { NODE_ENV: 'production', PAYMENT_PROVIDER: 'mock' }).getProvider(), 'none');
    assert.strictEqual(loadService(shipped(SERVICE), PROD_NO_KEYS).getProvider(), 'mock', 'the shipped fallback');
  });

  await test('AFTER: no order can be created while payment is off — 503 PAYMENT_UNAVAILABLE', async () => {
    const svc = loadService(working(SERVICE), PROD_UNSET);
    await assert.rejects(() => svc.createOrder({ amount: 100 }), (e) => e.statusCode === 503 && e.code === 'PAYMENT_UNAVAILABLE');
    const ctrl = working(CONTROLLER);
    const create = sliceHandler(ctrl, 'createRazorpayOrder');
    const gate = create.indexOf('gateway.isEnabled()');
    assert.ok(gate > 0 && gate < create.indexOf('Deposit.create('), 'refused before a PENDING row is written');
  });

  await test('AFTER: real Razorpay still verifies by HMAC — a good signature passes, a forged one does not', async () => {
    const env = { NODE_ENV: 'production', PAYMENT_PROVIDER: 'razorpay', RAZORPAY_KEY_ID: 'rzp_test_x', RAZORPAY_KEY_SECRET: 's3cret' };
    const svc = loadService(working(SERVICE), env);
    assert.strictEqual(svc.getProvider(), 'razorpay');
    const good = crypto.createHmac('sha256', 's3cret').update('order_1|pay_1').digest('hex');
    assert.strictEqual((await svc.verifyPayment({ orderId: 'order_1', paymentId: 'pay_1', signature: good })).ok, true);
    assert.strictEqual((await svc.verifyPayment({ orderId: 'order_1', paymentId: 'pay_1', signature: 'forged' })).ok, false);
  });

  await test('AFTER: development keeps the mock, as before', async () => {
    const svc = loadService(working(SERVICE), { NODE_ENV: 'development' });
    assert.strictEqual(svc.getProvider(), 'mock');
    assert.strictEqual((await svc.verifyPayment({ orderId: 'mock_1', paymentId: 'p', signature: 's' })).ok, true);
  });

  withEnv(ORIGINAL);
  console.log(results.join('\n'));
  console.log(`\n  ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})();
