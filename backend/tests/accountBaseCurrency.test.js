/**
 * C8 — an account must not be opened in a currency its deposits will never
 * credit.
 *
 * Run:  node tests/accountBaseCurrency.test.js
 *
 * No network, no database.
 *
 * Deposits credit USD unconditionally (walletController.BASE_CURRENCY), while
 * accounts were opened in INR — by default at signup, and from an unvalidated
 * `baseCurrency` on the request body at /accounts/new. So an account held TWO
 * wallets in two currencies: the one it was created with, and the USD one
 * every deposit went into.
 *
 * The screens then disagree by the converted value of the leftover, and that
 * gap DRIFTS on its own as the rate moves — the two numbers are never wrong by
 * the same amount twice, so nobody can reconcile them even once.
 */

process.env.NODE_ENV = 'test';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const USER_SRC = read('src/controllers/userController.js');
const AUTH_SRC = read('src/controllers/authController.js');
const WALLET_SRC = read('src/controllers/walletController.js');
const SCRIPT_SRC = read('scripts/consolidate-account-currency.js');

/* ── Harness ─────────────────────────────────────────────────────────── */

let passed = 0;
let failed = 0;
const results = [];

function test(name, fn) {
  try { fn(); passed++; results.push(`  ✓ ${name}`); }
  catch (err) { failed++; results.push(`  ✗ ${name}\n      ${err.message.split('\n')[0]}`); }
}

/* ══ The premise ═══════════════════════════════════════════════════════ */

test('deposits still credit USD unconditionally', () => {
  // If this ever stopped being true, forcing USD on the account would be the
  // wrong fix rather than the matching one.
  assert.ok(WALLET_SRC.includes("const BASE_CURRENCY = 'USD';"), 'the deposit currency moved');
  assert.ok(WALLET_SRC.includes('currency: BASE_CURRENCY'), 'deposits no longer credit the base');
});

/* ══ Both account creators open in USD ═════════════════════════════════ */

test('signup opens the first account in USD, not INR', () => {
  // Every new user got an INR account and an INR wallet before doing
  // anything at all — the largest source of the split.
  const at = AUTH_SRC.indexOf('const practiceAccount = await TradingAccount.create(');
  assert.ok(at >= 0, 'the signup account creation moved');
  const block = AUTH_SRC.slice(at, at + 700);
  assert.ok(block.includes("baseCurrency: 'USD'"), 'signup still opens in another currency');
  assert.ok(!block.includes("baseCurrency: 'INR'"));
  assert.ok(
    AUTH_SRC.includes("accountId: practiceAccount._id, currency: 'USD'"),
    'the signup wallet is still not USD',
  );
});

test('/accounts/new opens in USD regardless of what is asked for', () => {
  assert.ok(USER_SRC.includes("const ACCOUNT_BASE_CURRENCY = 'USD';"));
  assert.ok(
    USER_SRC.includes('baseCurrency: ACCOUNT_BASE_CURRENCY,'),
    'the account is still created from the request body',
  );
  assert.ok(
    USER_SRC.includes('currency: ACCOUNT_BASE_CURRENCY,'),
    'the wallet is still created from the request body',
  );
  assert.ok(
    !USER_SRC.includes("baseCurrency: baseCurrency || 'INR'"),
    'the INR default is still there',
  );
});

test('a non-USD request is REFUSED, not silently coerced', () => {
  // Coercing would hand back an account in a currency the caller did not ask
  // for, and they would reconcile against the wrong number.
  assert.ok(USER_SRC.includes("'UNSUPPORTED_BASE_CURRENCY'"), 'no explicit refusal');
  const at = USER_SRC.indexOf('UNSUPPORTED_BASE_CURRENCY');
  const around = USER_SRC.slice(Math.max(0, at - 700), at + 200);
  assert.ok(around.includes('String(baseCurrency).toUpperCase() !== ACCOUNT_BASE_CURRENCY'));
  assert.ok(/400/.test(around), 'the refusal is not a 400');
});

test('the guard is on the ENDPOINT, not only a dropdown', () => {
  // The client never sent baseCurrency at all — the field was reachable only
  // by calling the API directly, which is exactly why a UI-side fix would
  // have changed nothing.
  const handlerAt = USER_SRC.indexOf('const createAccount');
  const guardAt = USER_SRC.indexOf('UNSUPPORTED_BASE_CURRENCY');
  const createAt = USER_SRC.indexOf('await TradingAccount.create(');
  assert.ok(handlerAt >= 0 && guardAt > handlerAt, 'the check is not inside the handler');
  // And it runs BEFORE anything is created — refusing after the account
  // exists would leave one in a currency the refusal says is impossible.
  assert.ok(guardAt < createAt, 'the account is created before the currency is checked');
});

/* ══ The consolidation script ══════════════════════════════════════════ */

test('the script is dry-run by default', () => {
  assert.ok(SCRIPT_SRC.includes("const APPLY = process.argv.includes('--apply');"));
  assert.ok(
    SCRIPT_SRC.includes("console.log('\\nNothing was changed. Re-run with --apply to write.\\n');"),
    'the dry run does not say it changed nothing',
  );
  // The write loop must be unreachable without --apply.
  const guardAt = SCRIPT_SRC.indexOf('if (!APPLY) {');
  const writeAt = SCRIPT_SRC.indexOf("db.collection('wallets').updateOne(\n      { userId: p.acc.userId");
  assert.ok(guardAt > 0 && guardAt < writeAt, 'writes are not behind the --apply guard');
});

test('it refuses an account with open positions', () => {
  assert.ok(SCRIPT_SRC.includes("status: { $in: ['OPEN', 'CLOSING'] }"), 'it does not look for them');
  assert.ok(SCRIPT_SRC.includes('open position(s)'), 'it does not report them as a refusal');
  // CLOSING counts: a fill in flight still owns that margin.
  assert.ok(SCRIPT_SRC.includes("'CLOSING'"));
});

test('it refuses a wallet holding locked margin', () => {
  assert.ok(SCRIPT_SRC.includes('n(w.locked) > 0'), 'locked margin is not checked');
  assert.ok(SCRIPT_SRC.includes('locked'), 'the refusal does not name it');
});

test('it refuses a currency with no configured rate', () => {
  // A 1:1 guess here is the same failure A5 exists to remove.
  assert.ok(SCRIPT_SRC.includes('currencyService.isSupported(w.currency)'));
  assert.ok(SCRIPT_SRC.includes('no configured rate for'));
  assert.ok(SCRIPT_SRC.includes('{ strict: true }'), 'the conversion itself is not strict');
});

test('it re-checks the preconditions inside the write window', () => {
  // A position opened, or margin locked, between the scan and the write must
  // not be run over.
  const applyAt = SCRIPT_SRC.indexOf('/* ── Apply ─');
  const apply = SCRIPT_SRC.slice(applyAt);
  assert.ok(apply.includes('const stillOpen = await db.collection(\'positions\').countDocuments'));
  assert.ok(apply.includes('n(fresh.locked) > 0'), 'locked margin is not re-checked');
  assert.ok(
    apply.includes('String(fresh.balance) !== String(leg.wallet.balance)'),
    'a balance that moved during the run is not detected',
  );
});

test('it credits before it zeroes, so a crash over-counts rather than loses', () => {
  const applyAt = SCRIPT_SRC.indexOf('/* ── Apply ─');
  const apply = SCRIPT_SRC.slice(applyAt);
  const credit = apply.indexOf('balance: (before + sum).toFixed(2)');
  const zero = apply.indexOf("{ $set: { balance: '0' } }");
  assert.ok(credit > 0 && zero > 0, 'both steps are present');
  assert.ok(credit < zero, 'it zeroes the foreign wallet before crediting USD');
});

test('every move is written to the ledger', () => {
  // Otherwise a balance changes with nothing explaining it, which is exactly
  // what a user disputing their balance cannot be answered with.
  assert.ok(SCRIPT_SRC.includes("referenceType: 'CURRENCY_CONSOLIDATION'"));
  const count = (SCRIPT_SRC.match(/CURRENCY_CONSOLIDATION/g) || []).length;
  assert.ok(count >= 2, 'only one side of the move is recorded');
});

/* ══ Teeth ═════════════════════════════════════════════════════════════ */

test('FAILS against the old defaults — proving teeth', () => {
  // What both creators did.
  const oldSignup = { baseCurrency: 'INR', walletCurrency: 'INR' };
  const oldNew = (body) => body.baseCurrency || 'INR';
  assert.strictEqual(oldSignup.baseCurrency, 'INR');
  assert.strictEqual(oldNew({}), 'INR', 'the old default really was INR');
  assert.strictEqual(oldNew({ baseCurrency: 'EUR' }), 'EUR', 'and the body really was trusted');

  // Neither is reachable now.
  assert.ok(!AUTH_SRC.includes("baseCurrency: 'INR'"));
  assert.ok(!USER_SRC.includes("baseCurrency || 'INR'"));
});

/* ══ Report ════════════════════════════════════════════════════════════ */

console.log(results.join('\n'));
console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
