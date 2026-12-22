/**
 * Phase 0 / #7 — practice money must not cross into real money through
 * POST /wallet/transfers.
 *
 * Run:  node tests/practiceTransfer.test.js
 *
 * No network, no database.
 *
 * The handler is LIFTED VERBATIM from walletController.js — the shipped one
 * (commit de5e6d6) and the one in the working tree — and run against an in-memory
 * ledger: trading-account balances, the Main Wallet and the Bonus Wallet.
 * The same transfers replay through both, so the before / after numbers are
 * the handler's own arithmetic, not a re-statement of it. A checkout without
 * that commit skips the BEFORE replay, and says so.
 *
 * The last check holds the app to the same rule: its transfer picker
 * (mobile/src/utils/funds.ts transferOptions) leaves practice accounts off both
 * sides, and "practice" means the server's PRACTICE_ACCOUNT_TYPES.
 */

process.env.NODE_ENV = 'test';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { readMobile } = require('./helpers/mobileSource');

const root = path.join(__dirname, '../..');
// The last commit before the Phase 0 fix — the code as it was shipped.
const BEFORE_REV = 'de5e6d6';
const REL = 'backend/src/controllers/walletController.js';
const lf = (s) => s.replace(/\r\n/g, '\n');
const AFTER_SRC = lf(fs.readFileSync(path.join(root, REL), 'utf8'));
/** The handler as shipped, or null when this checkout does not have that commit. */
const BEFORE_SRC = (() => {
  try {
    return lf(execFileSync('git', ['show', `${BEFORE_REV}:${REL}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch (_) {
    return null;
  }
})();
const { PRACTICE_ACCOUNT_TYPES, practiceTransferRefusal } = require('../src/utils/practiceTransfer');

/** `const internalTransfer = asyncHandler(…);` — the whole handler, as shipped. */
function slice(src) {
  const start = src.indexOf('const internalTransfer = asyncHandler(');
  assert.ok(start >= 0, 'internalTransfer moved');
  const end = src.indexOf('\n});\n', start);
  assert.ok(end > start, 'end of internalTransfer not found');
  return src.slice(start, end + 4);
}

class AppError extends Error {
  constructor(message, status, code) { super(message); this.status = status; this.code = code; }
}

/** A fresh ledger and the handler wired to it. */
function load(src) {
  const balances = new Map();
  const wallets = { subscription: 0, bonus: 0 };
  const accounts = [];

  const move = (key, delta) => {
    const next = (balances.get(key) || 0) + delta;
    if (next < 0) throw new AppError('Insufficient balance', 402, 'INSUFFICIENT_BALANCE');
    balances.set(key, next);
  };
  const walletService = {
    debit: async ({ accountId, amount }) => move(String(accountId), -Number(amount)),
    credit: async ({ accountId, amount }) => move(String(accountId), Number(amount)),
  };
  const special = (name, code) => ({
    debit: async ({ amount }) => {
      if (wallets[name] < Number(amount)) throw new AppError('Insufficient', 402, code);
      wallets[name] -= Number(amount);
    },
    credit: async ({ amount }) => { wallets[name] += Number(amount); },
  });
  const fakeRequire = (p) => {
    if (p === '../models/TradingAccount') {
      return {
        findOne: async ({ _id, userId }) =>
          accounts.find((a) => String(a._id) === String(_id) && String(a.userId) === String(userId)) || null,
      };
    }
    if (p === '../services/subscriptionWalletService') return special('subscription', 'INSUFFICIENT_SUBSCRIPTION_BALANCE');
    if (p === '../services/bonusWalletService') return special('bonus', 'INSUFFICIENT_BONUS_BALANCE');
    throw new Error(`unexpected require in handler: ${p}`);
  };

  // eslint-disable-next-line no-new-func
  const handler = new Function(
    'asyncHandler', 'AppError', 'sendSuccess', 'walletService', 'require', 'practiceTransferRefusal',
    `${slice(src)}\nreturn internalTransfer;`,
  )((fn) => fn, AppError, (res, data) => { res.body = data; }, walletService, fakeRequire, practiceTransferRefusal);

  const account = (id, accountType, balance) => {
    accounts.push({ _id: id, userId: 'u1', accountType, accountNumber: id.toUpperCase() });
    balances.set(id, balance);
  };
  const transfer = async (fromAccountId, toAccountId, amount) => {
    const res = {};
    try {
      await handler({ userId: 'u1', body: { fromAccountId, toAccountId, currency: 'USD', amount } }, res);
      return { ok: true };
    } catch (e) {
      return { ok: false, status: e.status, code: e.code };
    }
  };
  const snapshot = () => ({
    demo: balances.get('demo1'),
    live: balances.get('live1'),
    live2: balances.get('live2'),
    main: wallets.subscription,
    bonus: wallets.bonus,
  });
  return { account, transfer, snapshot, wallets };
}

/** The scenario: a demo account seeded at the cap, and empty real money. */
async function replay(src) {
  const l = load(src);
  l.account('demo1', 'DEMO', 1000000); // userController DEMO_SEED_CAP
  l.account('live1', 'STANDARD', 0);
  l.account('live2', 'PRO', 100);
  const outcomes = {
    demoToLive: await l.transfer('demo1', 'live1', 500000),
    demoToMain: await l.transfer('demo1', 'subscription', 200000),
    demoToBonus: await l.transfer('demo1', 'bonus', 100000),
    liveToDemo: await l.transfer('live2', 'demo1', 10),
    liveToLive: await l.transfer('live2', 'live1', 40),
  };
  // Main → live, from real money put there honestly.
  l.wallets.subscription += 25;
  outcomes.mainToLive = await l.transfer('subscription', 'live1', 25);
  return { outcomes, after: l.snapshot() };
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
  const before = BEFORE_SRC ? await replay(BEFORE_SRC) : null;
  const after = await replay(AFTER_SRC);

  const realOf = (s) => s.live + s.live2 + s.main + s.bonus;
  console.log('\n  Replay — demo seeded 1,000,000; live1 0; live2 100; Main 0; Bonus 0');
  console.log('  ─────────────────────────────────────────────────────────────────────');
  if (before) console.log(`  BEFORE (de5e6d6):  demo ${before.after.demo}  live1 ${before.after.live}  live2 ${before.after.live2}  Main ${before.after.main}  Bonus ${before.after.bonus}  → real money ${realOf(before.after)}`);
  else console.log(`  BEFORE (${BEFORE_REV}):  not in this checkout — replay skipped`);
  console.log(`  AFTER  (fix):   demo ${after.after.demo}  live1 ${after.after.live}  live2 ${after.after.live2}  Main ${after.after.main}  Bonus ${after.after.bonus}  → real money ${realOf(after.after)}`);
  console.log('');

  if (!before) skip('BEFORE: the shipped handler turned 800,000 of play money into real balance', `commit ${BEFORE_REV} is not in this checkout`);
  else await test('BEFORE: the shipped handler turned 800,000 of play money into real balance', async () => {
    assert.deepStrictEqual(
      [before.outcomes.demoToLive.ok, before.outcomes.demoToMain.ok, before.outcomes.demoToBonus.ok],
      [true, true, true],
    );
    // 100 + 25 honest, 800,000 minted from the demo, and 10 of real money
    // stranded in the demo by the live → demo transfer.
    assert.strictEqual(realOf(before.after), 100 + 25 + 800000 - 10);
    assert.strictEqual(before.outcomes.liveToDemo.ok, true);
  });

  await test('AFTER: demo → live, Main and Bonus are refused with 403 DEMO_TRANSFER_FORBIDDEN', async () => {
    for (const k of ['demoToLive', 'demoToMain', 'demoToBonus']) {
      assert.deepStrictEqual(after.outcomes[k], { ok: false, status: 403, code: 'DEMO_TRANSFER_FORBIDDEN' }, k);
    }
  });

  await test('AFTER: live → demo is refused too', async () => {
    assert.deepStrictEqual(after.outcomes.liveToDemo, { ok: false, status: 403, code: 'DEMO_TRANSFER_FORBIDDEN' });
  });

  await test('AFTER: nothing was debited on a refusal — the demo keeps its 1,000,000', async () => {
    assert.strictEqual(after.after.demo, 1000000);
    assert.strictEqual(after.after.main, 0);
    assert.strictEqual(after.after.bonus, 0);
  });

  await test('AFTER: real money still moves — live → live and Main → live are unchanged', async () => {
    assert.strictEqual(after.outcomes.liveToLive.ok, true);
    assert.strictEqual(after.outcomes.mainToLive.ok, true);
    assert.strictEqual(after.after.live2, 60);
    assert.strictEqual(after.after.live, 40 + 25);
    assert.strictEqual(realOf(after.after), 100 + 25);
  });

  await test('the rule is the app\'s: no DEMO / VIRTUAL on either side', async () => {
    // The app's notion of practice money is the server's.
    const m = /const DEMO_ACCOUNT_TYPES = new Set\(\[([^\]]*)\]\);/.exec(readMobile('utils/brokerRouting.ts'));
    assert.ok(m, 'DEMO_ACCOUNT_TYPES was not found in mobile/src/utils/brokerRouting.ts');
    const appPractice = m[1].split(',').map((s) => s.trim().replace(/'/g, '')).filter(Boolean);
    assert.deepStrictEqual([...appPractice].sort(), [...PRACTICE_ACCOUNT_TYPES].sort());
    // …and its transfer picker leaves those accounts off both sides.
    const funds = readMobile('utils/funds.ts');
    assert.ok(funds.includes('export const isPractice = (accountType: string | null | undefined): boolean => isDemoAccount(accountType);'),
      'isPractice no longer means DEMO_ACCOUNT_TYPES');
    const at = funds.indexOf('export const transferOptions = ');
    assert.ok(at >= 0, 'transferOptions was not found in mobile/src/utils/funds.ts');
    assert.ok(funds.slice(at, funds.indexOf('\n];', at)).includes('.filter((a) => !isPractice(a.accountType))'),
      'the transfer picker offers practice accounts');
    assert.deepStrictEqual(practiceTransferRefusal(null, null), null);
    assert.deepStrictEqual(practiceTransferRefusal({ accountType: 'VIRTUAL' }, null)?.code, 'DEMO_TRANSFER_FORBIDDEN');
    assert.deepStrictEqual(practiceTransferRefusal({ accountType: 'DEMO' }, { accountType: 'DEMO' })?.code, 'DEMO_TRANSFER_FORBIDDEN');
  });

  console.log(results.join('\n'));
  console.log(`\n  ${passed} passed, ${failed} failed${skipped ? `, ${skipped} skipped` : ''}\n`);
  process.exit(failed ? 1 : 0);
})();
