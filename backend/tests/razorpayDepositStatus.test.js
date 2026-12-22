/**
 * A paid Razorpay deposit must end CONFIRMED — not credited and left PENDING
 * for an admin to credit a second time.
 *
 * Run:  node tests/razorpayDepositStatus.test.js
 *
 * No network, no database.
 *
 * verifyRazorpayPayment and the Razorpay webhook credited the wallet, then
 * set `status = 'COMPLETED'` — a value the Deposit model's enum does not have
 * (PENDING / CONFIRMED / REJECTED / CANCELLED). The save threw AFTER the
 * credit: the payer saw an error, the row stayed PENDING, and Admin → Deposits
 * → Confirm on that row (status PENDING passes its guard) credited the same
 * money again — confirmDeposit carries no dedupe key.
 *
 * Both Razorpay handlers are LIFTED VERBATIM from walletController.js — as
 * shipped (BEFORE_REV) and in the working tree — and confirmDeposit from
 * adminController.js, then replayed against an in-memory ledger whose
 * deposit row validates `status` against the REAL model's enum.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '../..');
// The last commit before this fix — the code as it was shipped.
const BEFORE_REV = '3744296';
const lf = (s) => s.replace(/\r\n/g, '\n');
const working = (rel) => lf(fs.readFileSync(path.join(root, rel), 'utf8'));
const shipped = (rel) => lf(execFileSync('git', ['show', `${BEFORE_REV}:${rel}`], { cwd: root, encoding: 'utf8' }));
const WALLET = 'backend/src/controllers/walletController.js';
const ADMIN = 'backend/src/controllers/adminController.js';

// The real enum, from the model itself.
const { Deposit: DepositModel } = require('../src/models/index');
const STATUSES = DepositModel.schema.path('status').enumValues;

function sliceHandler(src, name) {
  const start = src.indexOf(`const ${name} = asyncHandler(`);
  assert.ok(start >= 0, `${name} not found`);
  const end = src.indexOf('\n});\n', start);
  return src.slice(start, end + 4);
}

class AppError extends Error {
  constructor(message, statusCode = 400, code) { super(message); this.statusCode = statusCode; this.code = code; }
}

const SECRET = 'rzp_secret_for_replay';
const HOOK = 'rzp_webhook_secret_for_replay';
const sign = (secret, text) => crypto.createHmac('sha256', secret).update(text).digest('hex');

/**
 * One user, one 100 USD Razorpay deposit, one ledger that dedupes like
 * walletService. Like the database, a read hands out a fresh copy of the
 * STORED row, and save() stores only what the model's enum accepts.
 */
function world() {
  const ledger = new Set();
  const state = { balance: 0 };
  const stored = {
    _id: 'dep1', userId: 'u1', accountId: 'live1', currency: 'USD', amount: '100',
    method: 'RAZORPAY', txReference: 'order_1', status: 'PENDING', targetWallet: 'trading',
  };
  const load = () => ({
    ...stored,
    async save() {
      if (!STATUSES.includes(this.status)) {
        throw new Error(`Deposit validation failed: status: \`${this.status}\` is not a valid enum value for path \`status\`.`);
      }
      const { save, ...fields } = this;
      Object.assign(stored, fields);
    },
  });
  const dep = { get status() { return stored.status; } };
  const Deposit = {
    findOne: async (q) => (q.txReference === stored.txReference && (!q.userId || q.userId === stored.userId) ? load() : null),
    findById: async (id) => (id === stored._id ? load() : null),
  };
  const walletService = {
    credit: async ({ amount, dedupeKey }) => {
      if (dedupeKey && ledger.has(dedupeKey)) return;
      if (dedupeKey) ledger.add(dedupeKey);
      state.balance += Number(amount);
    },
  };
  return { dep, Deposit, walletService, state };
}

const gatewayFor = () => ({
  forUser: async () => ({ verifyPayment: async ({ orderId, paymentId, signature }) => ({ ok: sign(SECRET, `${orderId}|${paymentId}`) === signature }) }),
  forTenant: async () => ({ webhookSecret: HOOK }),
  safeEqual: (a, b) => a === b,
});
const platformService = {
  verifyPayment: async ({ orderId, paymentId, signature }) => ({ ok: sign(SECRET, `${orderId}|${paymentId}`) === signature }),
};
const partnerStub = { handleFirstQualifyingDeposit: async () => {} };
// The handlers' own require: the real crypto, a no-op partner programme.
const partner = (id) => (id === 'crypto' ? crypto : partnerStub);

function handlers(walletSrc, w) {
  const names = ['verifyRazorpayPayment', 'razorpayWebhook'];
  // eslint-disable-next-line no-new-func
  return new Function(
    'asyncHandler', 'AppError', 'sendSuccess', 'Deposit', 'paymentService', 'paymentGateway', 'walletService', 'WALLET_TX_TYPE', 'require',
    `${names.map((n) => sliceHandler(walletSrc, n)).join('\n')}\nreturn { ${names.join(', ')} };`,
  )((fn) => fn, AppError, () => {}, w.Deposit, platformService, gatewayFor(), w.walletService, { DEPOSIT: 'DEPOSIT' }, partner);
}

function adminConfirm(w) {
  // eslint-disable-next-line no-new-func
  return new Function(
    'asyncHandler', 'AppError', 'sendSuccess', 'Deposit', 'walletService', 'WALLET_TX_TYPE', 'require', 'logAction',
    `${sliceHandler(working(ADMIN), 'confirmDeposit')}\nreturn confirmDeposit;`,
  )((fn) => fn, AppError, () => {}, w.Deposit, w.walletService, { DEPOSIT: 'DEPOSIT' }, partner, async () => {});
}

const attempt = async (fn) => { try { await fn(); return 'ok'; } catch (e) { return e.message; } };
const res = () => ({ json() {}, status() { return this; } });

/** The payer verifies (or Razorpay calls the webhook), then an admin confirms the row. */
async function replay(walletSrc, via) {
  process.env.RAZORPAY_WEBHOOK_SECRET = HOOK; // what the shipped webhook reads
  const w = world();
  const h = handlers(walletSrc, w);
  let paid;
  if (via === 'verify') {
    paid = await attempt(() => h.verifyRazorpayPayment(
      { userId: 'u1', body: { orderId: 'order_1', paymentId: 'pay_1', signature: sign(SECRET, 'order_1|pay_1') } }, res(),
    ));
  } else {
    const body = { event: 'payment.captured', payload: { payment: { entity: { id: 'pay_1', order_id: 'order_1' } } } };
    paid = await attempt(() => h.razorpayWebhook(
      { body, headers: { 'x-razorpay-signature': sign(HOOK, JSON.stringify(body)) }, tenant: null }, res(),
    ));
  }
  const afterPayment = { balance: w.state.balance, status: w.dep.status };
  const confirm = await attempt(() => adminConfirm(w)({ params: { id: 'dep1' }, userId: 'admin1' }, res()));
  return { paid, afterPayment, confirm, final: w.state.balance };
}

let passed = 0;
let failed = 0;
const results = [];
async function test(name, fn) {
  try { await fn(); passed++; results.push(`  ✓ ${name}`); }
  catch (err) { failed++; results.push(`  ✗ ${name}\n      ${err.message.split('\n')[0]}`); }
}

(async () => {
  const runs = {};
  for (const via of ['verify', 'webhook']) {
    runs[via] = { before: await replay(shipped(WALLET), via), after: await replay(working(WALLET), via) };
  }

  console.log(`\n  Replay — a 100 USD Razorpay payment, then Admin → Deposits → Confirm on the same row (enum: ${STATUSES.join(' / ')})`);
  console.log('  ──────────────────────────────────────────────────────────────────────────────────────────────');
  for (const [via, r] of Object.entries(runs)) {
    for (const [when, x] of Object.entries(r)) {
      const label = `${via.padEnd(7)} ${when === 'before' ? `BEFORE (${BEFORE_REV})` : 'AFTER  (fix)    '}`;
      console.log(`  ${label}  after payment: credited ${x.afterPayment.balance}, row ${x.afterPayment.status}  ·  admin confirm: ${x.confirm === 'ok' ? 'credited' : 'refused'}  ·  total ${x.final}`);
    }
  }
  console.log('');

  await test('BEFORE: verify credits, then fails to save — the row stays PENDING and an admin confirm pays 200 for 100', async () => {
    const b = runs.verify.before;
    assert.ok(/not a valid enum value/.test(b.paid), b.paid);
    assert.deepStrictEqual(b.afterPayment, { balance: 100, status: 'PENDING' });
    assert.strictEqual(b.confirm, 'ok');
    assert.strictEqual(b.final, 200);
  });

  await test('BEFORE: the webhook does the same', async () => {
    const b = runs.webhook.before;
    assert.deepStrictEqual(b.afterPayment, { balance: 100, status: 'PENDING' });
    assert.strictEqual(b.final, 200);
  });

  await test('AFTER: verify credits once and the row is CONFIRMED — an admin confirm is refused; 100 paid, 100 credited', async () => {
    const a = runs.verify.after;
    assert.strictEqual(a.paid, 'ok');
    assert.deepStrictEqual(a.afterPayment, { balance: 100, status: 'CONFIRMED' });
    assert.strictEqual(a.confirm, 'Deposit already processed');
    assert.strictEqual(a.final, 100);
  });

  await test('AFTER: the webhook too', async () => {
    const a = runs.webhook.after;
    assert.strictEqual(a.paid, 'ok');
    assert.deepStrictEqual(a.afterPayment, { balance: 100, status: 'CONFIRMED' });
    assert.strictEqual(a.final, 100);
  });

  console.log(results.join('\n'));
  console.log(`\n  ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
