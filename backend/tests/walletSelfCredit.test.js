/**
 * Phase 0 / #8 and #9 — the Main and Bonus wallet "deposit" routes must not
 * credit balance that was never debited from real money.
 *
 * Run:  node tests/walletSelfCredit.test.js
 *
 * No network, no database.
 *
 *   #8  POST /subscription-wallet/deposit credited the Main Wallet with NO
 *       debit whenever the body said `paymentMethod: 'manual'` or carried
 *       any `paymentRef` — on a route open to every signed-in user.
 *   #9  Both /subscription-wallet/deposit and /bonus-wallet/deposit took a
 *       `sourceAccountId` with no account-type check, so a demo account's
 *       play balance could fund a real wallet.
 *
 * Both `deposit` handlers are LIFTED VERBATIM from their controllers — the
 * shipped ones (commit de5e6d6) and the working tree — and replayed against one
 * in-memory ledger, so the numbers below are the handlers' own arithmetic. A
 * checkout without that commit skips the BEFORE replay, and says so.
 *
 * The last check reads the app's wallet API (mobile/src/api/userWallets.api.ts)
 * to prove no client still sends the removed fields.
 */

process.env.NODE_ENV = 'test';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '../..');
// The last commit before the Phase 0 fix — the code as it was shipped.
const BEFORE_REV = 'de5e6d6';
const lf = (s) => s.replace(/\r\n/g, '\n');
const working = (rel) => lf(fs.readFileSync(path.join(root, rel), 'utf8'));
/** A file as shipped, or null when this checkout does not have that commit. */
const shipped = (rel) => {
  try {
    return lf(execFileSync('git', ['show', `${BEFORE_REV}:${rel}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch (_) {
    return null;
  }
};
const SUB = 'backend/src/controllers/subscriptionWalletController.js';
const BONUS = 'backend/src/controllers/bonusWalletController.js';
const { practiceTransferRefusal } = require('../src/utils/practiceTransfer');

function slice(src) {
  const start = src.indexOf('const deposit = asyncHandler(');
  assert.ok(start >= 0, 'deposit moved');
  const end = src.indexOf('\n});\n', start);
  assert.ok(end > start, 'end of deposit not found');
  return src.slice(start, end + 4);
}

class AppError extends Error {
  constructor(message, status, code) { super(message); this.status = status; this.code = code; }
}

/** One user's money: trading accounts, the Main Wallet and the Bonus Wallet. */
function ledger() {
  const accounts = [
    { _id: 'live1', userId: 'u1', accountType: 'STANDARD', accountNumber: 'L1', isActive: true, baseCurrency: 'USD', createdAt: 1 },
    { _id: 'demo1', userId: 'u1', accountType: 'DEMO', accountNumber: 'D1', isActive: true, baseCurrency: 'USD', createdAt: 2 },
  ];
  const balances = new Map([['live1', 100], ['demo1', 1000000]]);
  const wallets = { main: 0, bonus: 0 };
  let seq = 0;

  const matches = (a, q) =>
    String(a.userId) === String(q.userId)
    && (q._id === undefined || String(a._id) === String(q._id))
    && (q.isActive === undefined || a.isActive === q.isActive)
    && (!q.accountType || !q.accountType.$nin || !q.accountType.$nin.includes(a.accountType));
  const TradingAccount = {
    findOne(q) {
      const found = accounts.filter((a) => matches(a, q)).sort((x, y) => x.createdAt - y.createdAt)[0] || null;
      const p = Promise.resolve(found);
      p.sort = () => p;
      return p;
    },
  };
  const Wallet = { findOne: (q) => ({ lean: async () => ({ balance: String(balances.get(String(q.accountId)) || 0) }) }) };
  const walletService = {
    debit: async ({ accountId, amount }) => {
      const next = (balances.get(String(accountId)) || 0) - Number(amount);
      if (next < 0) throw new AppError('Insufficient funds', 402, 'INSUFFICIENT_FUNDS');
      balances.set(String(accountId), next);
      return { _id: `led${++seq}` };
    },
    credit: async ({ accountId, amount }) => {
      balances.set(String(accountId), (balances.get(String(accountId)) || 0) + Number(amount));
      return { _id: `led${++seq}` };
    },
  };
  const walletOf = (name) => ({
    credit: async ({ amount }) => { wallets[name] += Number(amount); return { wallet: { balance: wallets[name] }, tx: { _id: `tx${++seq}` } }; },
  });
  return {
    TradingAccount, Wallet, walletService,
    subscriptionWalletService: walletOf('main'),
    bonusWalletService: walletOf('bonus'),
    snapshot: () => ({ live: balances.get('live1'), demo: balances.get('demo1'), main: wallets.main, bonus: wallets.bonus }),
  };
}

function handlerFrom(src, serviceName, l) {
  // eslint-disable-next-line no-new-func
  return new Function(
    'asyncHandler', 'AppError', 'sendSuccess', serviceName, 'walletService', 'TradingAccount', 'Wallet',
    'WALLET_TX_TYPE', 'practiceTransferRefusal',
    `${slice(src)}\nreturn deposit;`,
  )(
    (fn) => fn, AppError, (res, data, status) => { res.body = data; res.status = status; },
    l[serviceName], l.walletService, l.TradingAccount, l.Wallet,
    { ADJUSTMENT: 'ADJUSTMENT' }, practiceTransferRefusal,
  );
}

async function call(handler, body) {
  try { await handler({ userId: 'u1', body }, {}); return { ok: true }; }
  catch (e) { return { ok: false, status: e.status, code: e.code }; }
}

/** Every request the two routes accept, through one set of handlers. */
async function replay(subSrc, bonusSrc) {
  const l = ledger();
  const main = handlerFrom(subSrc, 'subscriptionWalletService', l);
  const bonus = handlerFrom(bonusSrc, 'bonusWalletService', l);
  const o = {
    mainManual: await call(main, { amount: 50000, paymentMethod: 'manual' }),
    mainPaymentRef: await call(main, { amount: 30000, paymentRef: 'anything' }),
    mainFromDemo: await call(main, { amount: 100000, sourceAccountId: 'demo1' }),
    bonusFromDemo: await call(bonus, { amount: 70000, sourceAccountId: 'demo1' }),
    // The flows every client actually uses: { amount, sourceAccountId }.
    mainFromLive: await call(main, { amount: 40, sourceAccountId: 'live1' }),
    bonusFromLive: await call(bonus, { amount: 10, sourceAccountId: 'live1' }),
    mainDefault: await call(main, { amount: 5 }), // no source → oldest live account
  };
  return { o, s: l.snapshot() };
}

let passed = 0;
let failed = 0;
let skipped = 0;
const results = [];
async function test(name, fn) {
  try { await fn(); passed++; results.push(`  ✓ ${name}`); }
  catch (err) { failed++; results.push(`  ✗ ${name}\n      ${err.message.split('\n')[0]}`); }
}
const skip = (name, why) => { skipped++; results.push(`  - ${name}\n      skipped: ${why}`); };

(async () => {
  const [subShipped, bonusShipped] = [shipped(SUB), shipped(BONUS)];
  const before = subShipped && bonusShipped ? await replay(subShipped, bonusShipped) : null;
  const after = await replay(working(SUB), working(BONUS));
  const real = (s) => s.live + s.main + s.bonus;

  console.log('\n  Replay — live 100; demo 1,000,000; Main 0; Bonus 0');
  console.log('  ─────────────────────────────────────────────────────────────');
  if (before) console.log(`  BEFORE (de5e6d6):  live ${before.s.live}  demo ${before.s.demo}  Main ${before.s.main}  Bonus ${before.s.bonus}  → real money ${real(before.s)}`);
  else console.log(`  BEFORE (${BEFORE_REV}):  not in this checkout — replay skipped`);
  console.log(`  AFTER  (fix):   live ${after.s.live}  demo ${after.s.demo}  Main ${after.s.main}  Bonus ${after.s.bonus}  → real money ${real(after.s)}`);
  console.log('');

  if (!before) skip('BEFORE: 80,000 credited from nothing, and 170,000 moved in from a demo', `commit ${BEFORE_REV} is not in this checkout`);
  else await test('BEFORE: 80,000 credited from nothing, and 170,000 moved in from a demo', async () => {
    assert.deepStrictEqual(
      [before.o.mainManual.ok, before.o.mainPaymentRef.ok, before.o.mainFromDemo.ok, before.o.bonusFromDemo.ok],
      [true, true, true, true],
    );
    // 100 honest + 50,000 + 30,000 from nothing + 170,000 of play money.
    assert.strictEqual(real(before.s), 100 + 80000 + 170000);
  });

  await test("AFTER: 'manual' and paymentRef are refused — 400 UNSUPPORTED_DEPOSIT_METHOD", async () => {
    assert.deepStrictEqual(after.o.mainManual, { ok: false, status: 400, code: 'UNSUPPORTED_DEPOSIT_METHOD' });
    assert.deepStrictEqual(after.o.mainPaymentRef, { ok: false, status: 400, code: 'UNSUPPORTED_DEPOSIT_METHOD' });
  });

  await test('AFTER: a demo source is refused for both wallets — 403, nothing debited', async () => {
    assert.deepStrictEqual(after.o.mainFromDemo, { ok: false, status: 403, code: 'DEMO_TRANSFER_FORBIDDEN' });
    assert.deepStrictEqual(after.o.bonusFromDemo, { ok: false, status: 403, code: 'DEMO_TRANSFER_FORBIDDEN' });
    assert.strictEqual(after.s.demo, 1000000);
  });

  await test('AFTER: the real flows are unchanged — live → Main / Bonus, and the default source', async () => {
    for (const k of ['mainFromLive', 'bonusFromLive', 'mainDefault']) assert.strictEqual(after.o[k].ok, true, k);
    assert.deepStrictEqual(after.s, { live: 100 - 40 - 10 - 5, demo: 1000000, main: 45, bonus: 10 });
    assert.strictEqual(real(after.s), 100);
  });

  await test('no client sends the removed fields', async () => {
    // The app is the only client of these two routes (the admin console uses
    // the /admin/credit and /admin/debit routes instead).
    const callers = ['mobile/src/api/userWallets.api.ts'];
    for (const f of callers) {
      const src = fs.readFileSync(path.join(root, f), 'utf8');
      assert.ok(src.includes('/deposit`'), `${f} no longer calls a wallet deposit route — the scan is looking in the wrong place`);
      assert.ok(!/paymentMethod:\s*'manual'/.test(src) && !/paymentRef/.test(src), f);
    }
  });

  console.log(results.join('\n'));
  console.log(`\n  ${passed} passed, ${failed} failed${skipped ? `, ${skipped} skipped` : ''}\n`);
  process.exit(failed ? 1 : 0);
})();
