/**
 * C3 — hiding a payment method for DEPOSITS must not close it for
 * WITHDRAWALS.
 *
 * Run:  node tests/paymentMethodFlags.test.js
 *
 * No network, no database.
 *
 * Two problems, one shape:
 *
 *   • The withdraw form hardcoded ['UPI','BANK','CRYPTO'] and read no settings
 *     at all, so it offered rails the admin had switched off. A user picked
 *     one, the request queued, and it sat there with no way to pay it.
 *
 *   • The settings blob had a single `enabled` per method, governing the
 *     deposit picker. Giving withdrawals their own flag is only safe if it is
 *     SEEDED FROM THE PREVIOUS stored value — seed it from the freshly applied
 *     one and the very first "stop accepting UPI deposits" click also closes
 *     UPI payouts, silently, with no mention of withdrawals on screen.
 *
 * The seeding rule is LIFTED FROM adminController rather than restated: it is
 * a three-branch expression where each branch is a different wrong answer.
 * Its fallback (no stored withdrawal flag → the deposit one) lives in
 * utils/paymentMethods.railEnabled — injected here.
 *
 * Which rails are offered for payouts is utils/paymentMethods'
 * listWithdrawalRails (tests/withdrawalSchema.test.js proves the admin
 * console's copy agrees with it). The app reads the same settings document:
 * its adapter (mobile/src/api/wallet.api.ts) applies the same two flags, and
 * its payout filter (mobile/src/utils/funds.ts openPayoutTypes) is lifted and
 * run below against the server's flags.
 */

process.env.NODE_ENV = 'test';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { readMobile, stripTypes } = require('./helpers/mobileSource');

const root = path.join(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const ADMIN_SRC = read('backend/src/controllers/adminController.js');
const rails = require('../src/utils/paymentMethods');
const WALLET_API_SRC = readMobile('api/wallet.api.ts');
const FUNDS_SRC = readMobile('utils/funds.ts');
const PANELS_SRC = readMobile('components/funds/UserWalletPanels.tsx');
const PICKER_SRC = readMobile('components/funds/WithdrawalMethods.tsx');
/** Source with runs of whitespace collapsed, so a reformat does not fail a check. */
const flat = (s) => s.replace(/\s+/g, ' ');

/** The app's payout filter (utils/funds.ts openPayoutTypes), lifted and run. */
const openPayoutTypes = (() => {
  const types = /const PAYOUT_TYPES\b[^\n]*;/.exec(FUNDS_SRC);
  const from = FUNDS_SRC.indexOf('export const openPayoutTypes = ');
  assert.ok(types && from >= 0, 'openPayoutTypes was not found in mobile/src/utils/funds.ts');
  const fn = FUNDS_SRC.slice(from, FUNDS_SRC.indexOf('\n};', from) + 3).replace('export const ', 'const ');
  return new Function(`${stripTypes(`${types[0]}\n${fn}`)}\nreturn openPayoutTypes;`)();
})();
/** The app's view of a settings document: one rail per built-in payout type, flagged by the server's rule. */
const appRails = (payDetails) => ['UPI', 'BANK', 'CRYPTO']
  .map((id) => ({ id, withdrawalEnabled: rails.railEnabled(payDetails[id], 'withdrawal', id) }));

/** The real `seedWithdrawal`, compiled from the shipped file. */
function seedWithdrawal() {
  const from = ADMIN_SRC.indexOf('const seedWithdrawal = (prev, incoming, railId)');
  assert.ok(from >= 0, 'seedWithdrawal was not found in adminController');
  const to = ADMIN_SRC.indexOf(');', ADMIN_SRC.indexOf("rails.railEnabled(prev, 'withdrawal', railId)", from));
  const src = ADMIN_SRC.slice(from, to + 2);
  return new Function('rails', `${src}\nreturn seedWithdrawal;`)(rails);
}

/** The real merge loop, so the seed is tested where it is actually applied. */
function mergeSave(current, body) {
  const seed = seedWithdrawal();
  const merged = { ...current };
  for (const k of rails.FIXED_METHOD_IDS) {
    if (!body[k] || typeof body[k] !== 'object') continue;
    const prev = current[k] || {};
    merged[k] = { ...prev, ...body[k], withdrawalEnabled: seed(prev, body[k], k) };
  }
  return merged;
}

/** The rails the withdraw screens offer (the shared rule; see the header). */
const offeredRails = (payDetails) =>
  rails.listWithdrawalRails(payDetails).filter((r) => r.offered).map((r) => r.id);
/**
 * The three built-in rails among them — the ones these flags were written
 * for. Skrill, Neteller and custom rails follow the same switch, and are
 * offered with a generic field when the admin has not described them
 * (tests/withdrawalSchema.test.js).
 */
const withdrawalRails = (payDetails) =>
  offeredRails(payDetails).filter((id) => ['UPI', 'BANK', 'CRYPTO'].includes(id));

/* ── Harness ─────────────────────────────────────────────────────────── */

let passed = 0;
let failed = 0;
const results = [];

function test(name, fn) {
  try {
    fn();
    passed++;
    results.push(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    results.push(`  ✗ ${name}\n      ${err.message.split('\n')[0]}`);
  }
}

/* ══ THE SEEDING TRAP ══════════════════════════════════════════════════ */

test('hiding UPI for deposits does NOT close UPI payouts', () => {
  // The exact click the brief warns about, on a settings doc that has never
  // seen the new flag.
  const current = { UPI: { upiId: 'x@bank', enabled: true } };
  const saved = mergeSave(current, { UPI: { enabled: false } });

  assert.strictEqual(saved.UPI.enabled, false, 'deposits are off, as asked');
  assert.strictEqual(saved.UPI.withdrawalEnabled, true, 'payouts were closed too');
  assert.deepStrictEqual(withdrawalRails(saved), ['UPI', 'BANK', 'CRYPTO']);
});

test('the seed reads the PREVIOUS enabled, not the new one', () => {
  const seed = seedWithdrawal();
  // prev enabled, incoming disabling → withdrawals stay on.
  assert.strictEqual(seed({ enabled: true }, { enabled: false }), true);
  // prev already disabled for deposits, incoming re-enabling → withdrawals
  // were off before this save, and this save said nothing about them.
  assert.strictEqual(seed({ enabled: false }, { enabled: true }), false);
});

test('an explicit withdrawal choice always wins over the seed', () => {
  const seed = seedWithdrawal();
  assert.strictEqual(seed({ enabled: true }, { withdrawalEnabled: false }), false);
  assert.strictEqual(seed({ enabled: false }, { withdrawalEnabled: true }), true);
});

test('once stored, the withdrawal flag is never re-seeded from deposits', () => {
  const seed = seedWithdrawal();
  // An admin turned payouts off deliberately. A later deposit-only save must
  // not resurrect them.
  assert.strictEqual(seed({ enabled: true, withdrawalEnabled: false }, { enabled: false }), false);
  assert.strictEqual(seed({ enabled: false, withdrawalEnabled: true }, { enabled: true }), true);
});

test('a method never configured at all defaults to payouts ON', () => {
  const seed = seedWithdrawal();
  assert.strictEqual(seed({}, {}), true);
  assert.strictEqual(seed({}, { note: 'hello' }), true);
});

test('…except Razorpay, a deposit gateway, which starts closed for payouts', () => {
  const seed = seedWithdrawal();
  assert.strictEqual(seed({}, {}, 'RAZORPAY'), false);
  assert.strictEqual(seed({}, { withdrawalEnabled: true }, 'RAZORPAY'), true, 'an explicit choice still wins');
});

test('a second deposit-only save does not drift the withdrawal flag', () => {
  let doc = { UPI: { enabled: true } };
  doc = mergeSave(doc, { UPI: { enabled: false } });
  const afterFirst = doc.UPI.withdrawalEnabled;
  doc = mergeSave(doc, { UPI: { note: 'updated' } });
  assert.strictEqual(doc.UPI.withdrawalEnabled, afterFirst, 'the flag drifted on a later save');
  assert.strictEqual(doc.UPI.withdrawalEnabled, true);
});

test('a method absent from the body is left entirely alone', () => {
  const current = { UPI: { enabled: true, withdrawalEnabled: false }, BANK: { enabled: true } };
  const saved = mergeSave(current, { UPI: { enabled: false } });
  assert.deepStrictEqual(saved.BANK, { enabled: true }, 'BANK was rewritten');
});

/* ══ THE TWO FLAGS ARE INDEPENDENT IN BOTH DIRECTIONS ══════════════════ */

test('closing a payout rail does not stop deposits on it', () => {
  const saved = mergeSave({ CRYPTO: { enabled: true } }, { CRYPTO: { withdrawalEnabled: false } });
  assert.strictEqual(saved.CRYPTO.enabled, true, 'deposits were closed too');
  assert.strictEqual(saved.CRYPTO.withdrawalEnabled, false);
  assert.deepStrictEqual(withdrawalRails(saved), ['UPI', 'BANK']);
});

test('the app reads `enabled` for deposits and the withdrawal flag — with the server\'s fallback — for payouts', () => {
  const api = flat(WALLET_API_SRC);
  assert.ok(api.includes("const on = (config: Record<string, unknown>, key: string): boolean => config[key] !== false;"),
    'an absent switch no longer reads as on');
  assert.ok(api.includes("depositEnabled: on(c, 'enabled'),"), 'the deposit side no longer reads `enabled`');
  assert.ok(
    api.includes("withdrawalEnabled: c.withdrawalEnabled === undefined || c.withdrawalEnabled === null ? on(c, 'enabled') : on(c, 'withdrawalEnabled'),"),
    'the payout side no longer reads `withdrawalEnabled`, falling back to the deposit switch as railEnabled does',
  );
});

/* ══ THE WITHDRAWAL FORM NO LONGER HARDCODES ITS RAILS ═════════════════ */

test('the app\'s withdraw form reads the admin settings instead of hardcoding', () => {
  assert.ok(PANELS_SRC.includes('const allowTypes = useMemo(() => openPayoutTypes(rails), [rails]);'), 'the form does not filter on the settings');
  assert.ok(PANELS_SRC.includes('allowTypes={allowTypes}'), 'the filter is not passed to the picker');
  // The settings come from the endpoint the server actually serves.
  assert.ok(WALLET_API_SRC.includes('get<unknown>(ENDPOINTS.walletDepositDetails'), 'the app does not fetch the settings');
  assert.ok(readMobile('constants/env.ts').includes("'/api/wallet/deposit-details'"), 'the app fetches them from somewhere else');
  assert.ok(read('backend/src/routes/wallet.js').includes("router.get('/deposit-details', c.depositDetails);"), 'the server no longer serves them');
  assert.ok(read('backend/src/server.js').includes("app.use('/api/wallet', walletRoutes);"), 'the wallet routes moved');
});

test('a disabled rail is not rendered at all, not just refused on submit', () => {
  const saved = { UPI: { withdrawalEnabled: false } };
  assert.ok(!withdrawalRails(saved).includes('UPI'), 'the card still renders');
  assert.ok(!openPayoutTypes(appRails(saved)).includes('UPI'), 'the app still offers it');
});

test('the selection follows the offered rails', () => {
  // Otherwise the form sits on a destination that is no longer offered and
  // submits it anyway. The withdrawal form picks a SAVED METHOD rather than a
  // rail (see C5), so the clearing lives in the app's WithdrawalMethodPicker —
  // which drops a selection the moment it stops qualifying.
  assert.ok(
    PICKER_SRC.includes('if (verified.some((m) => m.id === value)) return;'),
    'a stale selection can still be submitted',
  );
  assert.ok(
    PANELS_SRC.includes('const canSubmit = amountValid && !!methodId;'),
    'submit is not gated on an actual destination',
  );
});

test('an all-closed config says so, rather than offering rails that will not pay', () => {
  // This used to fall back to all three rails. The screen now lists exactly
  // the rails the admin opened (Admin → Payments → Withdrawal details), so an
  // admin who closed them all gets that — with the reason on screen.
  const all = {
    UPI: { withdrawalEnabled: false }, BANK: { withdrawalEnabled: false }, CRYPTO: { withdrawalEnabled: false },
    SKRILL: { withdrawalEnabled: false }, NETELLER: { withdrawalEnabled: false },
  };
  assert.strictEqual(offeredRails(all).length, 0, 'the filter itself keeps none');
  assert.deepStrictEqual(openPayoutTypes(appRails(all)), [], 'the app still offers a closed rail');
  assert.ok(PICKER_SRC.includes('a payout rail that is currently closed'), 'the empty case is not explained');
});

test('an UNREADABLE setting still offers the built-in rails', () => {
  // A failed read is not "every rail closed": with nothing loaded the app
  // offers UPI, Bank and Crypto, as the server does for an empty record.
  assert.deepStrictEqual(openPayoutTypes([]), ['UPI', 'BANK', 'CRYPTO'], 'nothing loaded reads as every rail closed');
  assert.deepStrictEqual(withdrawalRails({}), ['UPI', 'BANK', 'CRYPTO']);
  // …and, with no withdrawal switch to say otherwise, Skrill and Neteller with
  // the generic field. Razorpay stays closed until opened.
  assert.deepStrictEqual(offeredRails({}), ['UPI', 'BANK', 'CRYPTO', 'SKRILL', 'NETELLER']);
});

/* ══ Backwards compatibility ═══════════════════════════════════════════ */

test('a settings document written before this flag existed keeps every rail', () => {
  const legacy = { UPI: { upiId: 'a@b' }, BANK: { ifsc: 'X' }, CRYPTO: { address: 'z' } };
  assert.deepStrictEqual(withdrawalRails(legacy), ['UPI', 'BANK', 'CRYPTO']);
});

/* ══ Teeth ═════════════════════════════════════════════════════════════ */

test('FAILS against the naive seed — proving this test has teeth', () => {
  // The obvious wrong implementation: seed from the merged result.
  const naive = (prev, incoming) => {
    const merged = { ...prev, ...incoming };
    return merged.enabled !== false;
  };
  assert.strictEqual(
    naive({ enabled: true }, { enabled: false }),
    false,
    'the naive seed really does close payouts on a deposit-only save',
  );
  assert.strictEqual(seedWithdrawal()({ enabled: true }, { enabled: false }), true);
});

/* ══ Report ════════════════════════════════════════════════════════════ */

console.log(results.join('\n'));
console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
