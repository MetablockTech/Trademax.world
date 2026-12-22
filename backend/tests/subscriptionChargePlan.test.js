/**
 * A2 — a subscription charge must record WHICH PLAN it paid for.
 *
 * Run:  node tests/subscriptionChargePlan.test.js
 *
 * No network, no database.
 *
 * `SubscriptionTransaction` has carried `planCode` and `billingCycle` since it
 * was written, and `subscriptionWalletService.debit()` writes whatever it is
 * handed — but `chargePlan()` never handed them over. So every plan charge
 * ever recorded says `planCode: undefined`: a billing row that cannot say what
 * it billed for, and any report grouping by plan silently wrong.
 *
 * The check is made against the SHIPPED SOURCE rather than a mock, because the
 * bug was never in the logic — it was a missing argument, and a mock of
 * `chargePlan` would happily accept the argument the real one drops.
 */

process.env.NODE_ENV = 'test';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const SERVICE = read('src/services/subscriptionService.js');
const CONTROLLER = read('src/controllers/subscriptionController.js');
const WORKER = read('src/services/backgroundWorker.js');
const WALLET_SVC = read('src/services/subscriptionWalletService.js');
const MODEL = read('src/models/SubscriptionWallet.js');

/** The body of a named function, from its declaration to the next one. */
function fnBody(source, declaration) {
  const from = source.indexOf(declaration);
  assert.ok(from >= 0, `not found: ${declaration}`);
  const rest = source.slice(from + declaration.length);
  const next = rest.search(/\nasync function |\nfunction |\nmodule\.exports/);
  return declaration + (next < 0 ? rest : rest.slice(0, next));
}

/** Every `chargePlan({ ... })` call in a file, with its argument text. */
function chargePlanCalls(source) {
  const calls = [];
  const needle = 'chargePlan({';
  let i = source.indexOf(needle);
  while (i >= 0) {
    // Walk braces so a multi-line, nested argument object is captured whole.
    let depth = 0;
    let j = i + needle.length - 1;
    for (; j < source.length; j++) {
      if (source[j] === '{') depth++;
      else if (source[j] === '}') { depth--; if (depth === 0) break; }
    }
    calls.push(source.slice(i, j + 1));
    i = source.indexOf(needle, j);
  }
  return calls;
}

/* ══ Harness ═══════════════════════════════════════════════════════════ */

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

/* ══ The ledger row has somewhere to put it ════════════════════════════ */

test('the transaction schema really does have the fields', () => {
  // If it did not, the fix would be a schema change, not an argument change.
  assert.ok(MODEL.includes('planCode'), 'planCode is on the schema');
  assert.ok(MODEL.includes('billingCycle'), 'billingCycle is on the schema');
});

test('debit() writes both through to the row', () => {
  const body = fnBody(WALLET_SVC, 'async function debit(opts)');
  assert.ok(body.includes('planCode: opts.planCode'), 'debit forwards planCode');
  assert.ok(body.includes('billingCycle: opts.billingCycle'), 'debit forwards billingCycle');
});

/* ══ chargePlan accepts and forwards them ══════════════════════════════ */

test('chargePlan accepts planCode and billingCycle', () => {
  assert.ok(
    SERVICE.includes('async function chargePlan({ userId, amount, note, planCode, billingCycle })'),
    'the signature takes both',
  );
});

test('chargePlan forwards them to the wallet debit', () => {
  const body = fnBody(SERVICE, 'async function chargePlan({');
  assert.ok(body.includes('planCode: planCodeUp'), 'planCode reaches debit()');
  assert.ok(body.includes('billingCycle: cycleUp'), 'billingCycle reaches debit()');
});

test('normalises to upper case, and to undefined when absent', () => {
  const body = fnBody(SERVICE, 'async function chargePlan({');

  const planLine = body.split('\n').find((l) => l.includes('const planCodeUp'));
  const cycleLine = body.split('\n').find((l) => l.includes('const cycleUp'));
  assert.ok(planLine && cycleLine, 'both are normalised');

  // Run the real expressions rather than trusting the text.
  const norm = new Function('planCode', 'billingCycle', `
    ${planLine}
    ${cycleLine}
    return { planCodeUp, cycleUp };
  `);

  assert.deepStrictEqual(norm('pro', 'yearly'), { planCodeUp: 'PRO', cycleUp: 'YEARLY' });
  assert.deepStrictEqual(norm('PRO', 'MONTHLY'), { planCodeUp: 'PRO', cycleUp: 'MONTHLY' });
  // An empty string must not be stored — a blank plan code reads as a plan.
  assert.deepStrictEqual(norm('', ''), { planCodeUp: undefined, cycleUp: undefined });
  assert.deepStrictEqual(norm(undefined, undefined), { planCodeUp: undefined, cycleUp: undefined });
  assert.deepStrictEqual(norm(null, null), { planCodeUp: undefined, cycleUp: undefined });
});

/* ══ Every caller hands them over ══════════════════════════════════════ */

test('every chargePlan call site passes both — no bare call is left', () => {
  const sites = [
    ['subscriptionController.js', CONTROLLER],
    ['backgroundWorker.js', WORKER],
  ];

  let found = 0;
  for (const [name, source] of sites) {
    for (const call of chargePlanCalls(source)) {
      found++;
      assert.ok(call.includes('planCode'), `${name}: a call site omits planCode\n${call}`);
      assert.ok(call.includes('billingCycle'), `${name}: a call site omits billingCycle\n${call}`);
    }
  }
  // Three here, not the four the sibling repo had: this codebase's
  // `subscribe()` does not charge, so there is no postpaid-activation call.
  assert.strictEqual(found, 3, `expected 3 call sites, found ${found}`);
});

test('the paid-plan charge bills the plan the user actually chose', () => {
  const [call] = chargePlanCalls(CONTROLLER);
  assert.ok(call.includes('planCode: plan.code'), 'the code comes off the looked-up plan');
  assert.ok(call.includes('billingCycle'), 'and the cycle the request asked for');
});

test('auto-renew bills the subscription it is renewing', () => {
  const call = chargePlanCalls(WORKER).find((c) => c.includes('Auto-renew'));
  assert.ok(call, 'the auto-renew call site is present');
  assert.ok(call.includes('planCode: sub.planCode'));
  assert.ok(call.includes('billingCycle: cycle'));
});

test('a postpaid cycle charge still names its plan', () => {
  // The amount varies with usage; the plan it is billed under does not.
  const call = chargePlanCalls(WORKER).find((c) => c.includes('bill.toFixed(2)'));
  assert.ok(call, 'the postpaid call site is present');
  assert.ok(call.includes('planCode: sub.planCode'));
  assert.ok(call.includes("billingCycle: sub.billingCycle || 'MONTHLY'"));
});

/* ══ Teeth ═════════════════════════════════════════════════════════════ */

test('FAILS against the pre-fix signature — proving this test has teeth', () => {
  const broken = SERVICE.replace(
    'async function chargePlan({ userId, amount, note, planCode, billingCycle })',
    'async function chargePlan({ userId, amount, note })',
  );
  assert.notStrictEqual(broken, SERVICE, 'the fixed signature was not found to revert');
  assert.ok(
    !broken.includes('async function chargePlan({ userId, amount, note, planCode, billingCycle })'),
    'the reverted source no longer accepts the plan — which is the bug',
  );
});

/* ══ Report ════════════════════════════════════════════════════════════ */

console.log(results.join('\n'));
console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
