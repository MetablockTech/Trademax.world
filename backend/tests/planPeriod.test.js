/**
 * C7 — a postpaid plan must show when its period ends.
 *
 * Run:  node tests/planPeriod.test.js
 *
 * No network, no database.
 *
 * A postpaid plan has no `expiresAt` ON PURPOSE: its monthlyPrice is 0, so a
 * fixed expiry date would read as lapsed and downgrade the user. What it has
 * is `nextBillingAt`, seeded one cycle out by `subscribe()` and advanced by
 * the worker each time it bills.
 *
 * A screen that reads `expiresAt` alone shows a postpaid subscriber no date
 * at all — or worse, prints "No renewal scheduled", which is the opposite of
 * true: postpaid is the plan that renews automatically, every month, in
 * arrears.
 *
 * The app's side is LIFTED FROM its shipped source and run: the subscription
 * adapter's period fields (mobile/src/api/account.extra.api.ts renewsAt /
 * renewsKind) and the Main Wallet's countdown and label (mobile/src/utils/
 * funds.ts planCountdown / planPeriodLabel). The backend halves of the
 * contract (expiresAt null, nextBillingAt seeded) are asserted against the
 * shipped service — so neither side can move without this failing.
 */

process.env.NODE_ENV = 'test';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { readMobile, stripTypes } = require('./helpers/mobileSource');

const root = path.join(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const SERVICE_SRC = read('backend/src/services/subscriptionService.js');
const ADAPTER_SRC = readMobile('api/account.extra.api.ts');
const FUNDS_SRC = readMobile('utils/funds.ts');
const WALLET_VIEW_SRC = readMobile('screens/funds/views/MainWalletView.tsx');
const PLANS_SRC = readMobile('screens/plans/PlansScreen.tsx');

/** `const name = …` through the end of its statement, from a shipped file. */
const lift = (src, decl, end = '\n};') => {
  const from = src.indexOf(decl);
  assert.ok(from >= 0, `${decl.trim()} was not found`);
  return src.slice(from, src.indexOf(end, from) + end.length).replace(/^export /, '');
};

/**
 * The app's helpers, lifted and run. `period(sub)` is what the adapter keeps
 * of GET /subscriptions/me's `subscription`; the rest take its result.
 */
const helper = (() => {
  const renewsAt = /^\s*renewsAt: [^\n]+,$/m.exec(ADAPTER_SRC);
  const renewsKind = /^\s*renewsKind: [^\n]+,$/m.exec(ADAPTER_SRC);
  assert.ok(renewsAt && renewsKind, 'the adapter no longer maps renewsAt / renewsKind');
  const body = [
    lift(ADAPTER_SRC, 'const str = ', ';\n'),
    `const period = (sub) => ({\n${renewsAt[0]}\n${renewsKind[0]}\n});`,
    lift(FUNDS_SRC, 'const MONTHS = ', ';\n'),
    lift(FUNDS_SRC, 'const pad = ', ';\n'),
    lift(FUNDS_SRC, 'const parseDate = '),
    lift(FUNDS_SRC, 'export const fmtDay = '),
    lift(FUNDS_SRC, 'export const planCountdown = '),
    lift(FUNDS_SRC, 'export const planPeriodLabel = '),
  ].join('\n');
  const h = new Function(`${stripTypes(body)}\nreturn { period, planCountdown, planPeriodLabel };`)();
  // The API sends dates as ISO strings; the tests below may pass Dates.
  const wire = (sub) => (sub == null ? sub : JSON.parse(JSON.stringify(sub)));
  return {
    period: (sub) => h.period(wire(sub) ?? {}),
    planCountdown: (sub, now) => h.planCountdown(h.period(wire(sub) ?? {}), now),
    planPeriodLabel: (sub) => h.planPeriodLabel(h.period(wire(sub) ?? {})),
  };
})();

const DAY = 86400000;
const NOW = new Date('2026-09-25T12:00:00Z');

/* ── Harness ─────────────────────────────────────────────────────────── */

let passed = 0;
let failed = 0;
const results = [];

function test(name, fn) {
  try { fn(); passed++; results.push(`  ✓ ${name}`); }
  catch (err) { failed++; results.push(`  ✗ ${name}\n      ${err.message.split('\n')[0]}`); }
}

/* ══ The backend contract this depends on ══════════════════════════════ */

test('postpaid is still given no expiry, and a billing anchor instead', () => {
  // If either of these changed, the fallback below would be wrong.
  assert.ok(SERVICE_SRC.includes('if (isPostpaid) expiresAt = null;'), 'postpaid now has an expiry');
  assert.ok(
    SERVICE_SRC.includes('const nextBillingAt = isPostpaid ? new Date(Date.now() + monthlyVal * unitMs) : null;'),
    'the billing anchor is no longer seeded one cycle out',
  );
});

test('the API sends the whole subscription, so nextBillingAt reaches the app', () => {
  const ctrl = read('backend/src/controllers/subscriptionController.js');
  assert.ok(
    ctrl.includes('Subscription.findOne({ userId: req.userId }).populate(\'planId\').lean()'),
    'the shape of /subscriptions/me changed',
  );
  // No projection means every field, including nextBillingAt.
  assert.ok(!/findOne\(\{ userId: req\.userId \}\)\.select\(/.test(ctrl));
});

/* ══ The fallback ══════════════════════════════════════════════════════ */

test('a fixed-term plan still uses its expiry', () => {
  const end = helper.period({ expiresAt: '2026-10-25T00:00:00.000Z', nextBillingAt: null });
  assert.deepStrictEqual(end, { renewsAt: '2026-10-25T00:00:00.000Z', renewsKind: 'expiry' });
});

test('a postpaid plan falls back to its billing date', () => {
  const end = helper.period({ expiresAt: null, nextBillingAt: '2026-10-25T00:00:00.000Z' });
  assert.deepStrictEqual(end, { renewsAt: '2026-10-25T00:00:00.000Z', renewsKind: 'billing' });
});

test('an expiry wins when a plan somehow has both', () => {
  const end = helper.period({
    expiresAt: '2026-10-01T00:00:00Z',
    nextBillingAt: '2026-11-01T00:00:00Z',
  });
  assert.strictEqual(end.renewsKind, 'expiry');
  assert.strictEqual(end.renewsAt, '2026-10-01T00:00:00Z');
});

test('a plan with neither has no period, and says so rather than guessing', () => {
  const none = { renewsAt: null, renewsKind: null };
  assert.deepStrictEqual(helper.period({ expiresAt: null, nextBillingAt: null }), none);
  assert.deepStrictEqual(helper.period(null), none);
  assert.deepStrictEqual(helper.period(undefined), none);
});

test('a malformed date is treated as absent, not as 1970', () => {
  assert.strictEqual(helper.planCountdown({ expiresAt: 'not-a-date' }, NOW), null);
  assert.strictEqual(helper.planPeriodLabel({ expiresAt: 'not-a-date' }), 'No renewal scheduled');
});

/* ══ The countdown ═════════════════════════════════════════════════════ */

test('counts down to the billing date on a postpaid plan', () => {
  const c = helper.planCountdown(
    { expiresAt: null, nextBillingAt: new Date(NOW.getTime() + 12 * DAY + 4 * 3600000) },
    NOW,
  );
  assert.strictEqual(c.label, '12d 4h');
  assert.strictEqual(c.expired, false);
});

test('a lapsed EXPIRY reads as expired', () => {
  const c = helper.planCountdown({ expiresAt: new Date(NOW.getTime() - DAY) }, NOW);
  assert.strictEqual(c.expired, true);
  assert.strictEqual(c.label, 'Expired');
});

test('an overdue BILLING date does not read as expired', () => {
  // The worker has not billed yet. Telling a paying user they had been cut
  // off would be a different fact, and a false one.
  const c = helper.planCountdown({ expiresAt: null, nextBillingAt: new Date(NOW.getTime() - DAY) }, NOW);
  assert.strictEqual(c.expired, false, 'a pending bill was reported as a lapse');
  assert.strictEqual(c.label, 'Billing due');
});

test('no period means no countdown', () => {
  assert.strictEqual(helper.planCountdown({}, NOW), null);
});

/* ══ The label ═════════════════════════════════════════════════════════ */

test('the tile no longer claims a postpaid plan has no renewal', () => {
  const label = helper.planPeriodLabel({ expiresAt: null, nextBillingAt: '2026-10-25T00:00:00Z' });
  assert.ok(!/no renewal/i.test(label), `still says: ${label}`);
  assert.ok(/next bill/i.test(label), `does not name the billing date: ${label}`);
});

test('an expiry and a billing date are named differently', () => {
  // One is the date access ends, the other the date money is taken. Calling
  // both "Renews" hides which is which.
  const expiry = helper.planPeriodLabel({ expiresAt: '2026-10-25T00:00:00Z' });
  const billing = helper.planPeriodLabel({ nextBillingAt: '2026-10-25T00:00:00Z' });
  assert.notStrictEqual(expiry, billing);
  assert.ok(!/next bill/i.test(expiry));
});

test('a plan with no period still gets an honest phrase', () => {
  assert.strictEqual(helper.planPeriodLabel({}), 'No renewal scheduled');
});

/* ══ Every screen uses it ══════════════════════════════════════════════ */

test('the Main Wallet and Plans screens show the period the adapter resolved', () => {
  assert.ok(WALLET_VIEW_SRC.includes('planCountdown(sub)'), 'the Main Wallet does not count down');
  assert.ok(WALLET_VIEW_SRC.includes('{planPeriodLabel(sub)}'), 'the Main Wallet does not use the shared label');
  assert.ok(
    PLANS_SRC.includes("label={mine.renewsKind === 'billing' ? 'Next bill' : 'Renews'}"),
    'the Plans screen does not tell a billing date from an expiry',
  );
});

test('no screen still reads expiresAt alone', () => {
  for (const [name, src] of [['MainWalletView', WALLET_VIEW_SRC], ['PlansScreen', PLANS_SRC]]) {
    assert.ok(!src.includes('expiresAt'), `${name} reads expiresAt itself instead of the resolved period`);
    assert.ok(!src.includes("'No renewal scheduled'"), `${name} hardcodes the false phrase`);
  }
});

/* ══ Teeth ═════════════════════════════════════════════════════════════ */

test('FAILS against the old expiresAt-only read — proving teeth', () => {
  const postpaid = { expiresAt: null, nextBillingAt: new Date(NOW.getTime() + 12 * DAY) };

  // What every screen did.
  const old = (sub) => (sub?.expiresAt ? new Date(sub.expiresAt).toLocaleDateString() : 'No renewal scheduled');
  assert.strictEqual(old(postpaid), 'No renewal scheduled', 'the old code really did say that');

  // And what it says now.
  assert.ok(/next bill/i.test(helper.planPeriodLabel(postpaid)));
});

/* ══ Report ════════════════════════════════════════════════════════════ */

console.log(results.join('\n'));
console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
