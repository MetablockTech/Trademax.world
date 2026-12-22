/**
 * C2 — every reason a position can close for must be named, and a stop-out
 * must never be reported as a manual close.
 *
 * Run:  node tests/closeReasonLabels.test.js
 *
 * No network, no database.
 *
 * A label map that covered seven of the twelve reasons the backend writes,
 * and fell back to the literal word "Manual", displayed an account liquidated
 * at zero equity — a STOP_OUT — to the trader as their own decision.
 *
 * This test reads the SHIPPED backend schema and checks it against:
 *   • the app's map (mobile/src/constants/trading.ts CLOSE_REASON_LABEL and
 *     closeReasonLabel, loaded and run) — every reason named, none of them
 *     passed off as another;
 *   • the admin console's Orders filter (admin/src/pages/Orders.jsx), which
 *     must only offer reasons the server's filter whitelist accepts.
 * A reason added to the schema later fails here rather than appearing in the
 * UI as somebody's manual close.
 */

process.env.NODE_ENV = 'test';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { MOBILE_SRC, importMobile, readMobile } = require('./helpers/mobileSource');

const root = path.join(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

/* ── What the backend can write ──────────────────────────────────────── */

const POSITION_SRC = read('backend/src/models/Position.js');

/** The closeReason enum, from the schema. */
function schemaReasons() {
  const m = /enum:\s*\[([^\]]*'INSTRUMENT_DISABLED_FORCE_CLOSE'[^\]]*)\]/.exec(POSITION_SRC);
  assert.ok(m, 'the closeReason enum was not found in Position.js');
  return m[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '')).filter(Boolean);
}

/** Every literal the backend actually stamps, across all services. */
function writtenReasons() {
  const files = [
    'backend/src/services/backgroundWorker.js',
    'backend/src/services/copyTradingService.js',
    'backend/src/services/instrumentAdmin.service.js',
    'backend/src/controllers/orderController.js',
    'backend/src/controllers/adminOrdersController.js',
  ];
  const found = new Set();
  for (const f of files) {
    const src = read(f);
    for (const m of src.matchAll(/closeReason:\s*'([A-Z_]+)'/g)) found.add(m[1]);
    // The worker passes the reason as a variable; those literals live in the
    // call sites, e.g. liquidateAll(..., 'STOP_OUT').
    for (const m of src.matchAll(/liquidateAll\([^)]*'([A-Z_]+)'\s*\)/g)) found.add(m[1]);
    for (const m of src.matchAll(/reason = '([A-Z_]+)'/g)) found.add(m[1]);
  }
  return [...found];
}

/** The reasons GET /admin/orders/closed will filter on. */
function serverFilterReasons() {
  const m = /const VALID_CLOSE_REASONS = \[([^\]]*)\]/.exec(read('backend/src/controllers/adminOrdersController.js'));
  assert.ok(m, 'VALID_CLOSE_REASONS was not found in adminOrdersController.js');
  return m[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '')).filter(Boolean);
}

/* ── What the app and the admin console say ──────────────────────────── */

const app = importMobile('constants/trading.ts');
const ADMIN_ORDERS_SRC = read('admin/src/pages/Orders.jsx');

/** The admin Orders page's close-reason filter values ('' = All). */
const adminFilterValues = () => {
  const from = ADMIN_ORDERS_SRC.indexOf('const CLOSE_REASON_OPTIONS = [');
  assert.ok(from >= 0, 'CLOSE_REASON_OPTIONS was not found in admin/src/pages/Orders.jsx');
  const block = ADMIN_ORDERS_SRC.slice(from, ADMIN_ORDERS_SRC.indexOf('];', from));
  return [...block.matchAll(/value:\s*'([A-Z_]*)'/g)].map((m) => m[1]).filter(Boolean);
};

/** Every app source file, tests excluded. */
function appSources(dir = MOBILE_SRC, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== '__tests__') appSources(p, out); } else if (/\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

/* ── Harness ─────────────────────────────────────────────────────────── */

let passed = 0;
let failed = 0;
const results = [];

async function test(name, fn) {
  try {
    await fn();
    passed++;
    results.push(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    results.push(`  ✗ ${name}\n      ${err.message.split('\n')[0]}`);
  }
}

(async () => {
/* ══ The schema admits everything that is written ══════════════════════ */

await test('every reason the backend stamps is in the schema enum', () => {
  const schema = new Set(schemaReasons());
  const written = writtenReasons();
  assert.ok(written.length >= 8, `only found ${written.length} written reasons — the scan broke`);
  for (const r of written) {
    // COPY_MASTER_CLOSED reached the database through an update, and updates
    // skip enum validation — so the schema denied a value it was storing.
    assert.ok(schema.has(r), `the backend writes ${r} but the schema forbids it`);
  }
});

/* ══ Every schema reason has a label in the app ════════════════════════ */

await test('the app map names every reason in the enum', async () => {
  const { CLOSE_REASON_LABEL } = await app;
  for (const r of schemaReasons()) {
    assert.ok(CLOSE_REASON_LABEL[r], `no app label for ${r}`);
  }
});

/* ══ The admin filter only offers what the server filters on ═══════════ */

await test('every reason the admin Orders filter offers is one the server filters on', () => {
  // The server drops a closeReason it does not whitelist, so an option
  // outside the list silently returns every closed trade.
  const accepted = new Set(serverFilterReasons());
  const schema = new Set(schemaReasons());
  for (const r of accepted) assert.ok(schema.has(r), `the server filters on ${r}, which the schema forbids`);
  const offered = adminFilterValues();
  assert.ok(offered.length >= 3, `only found ${offered.length} filter options — the scan broke`);
  for (const r of offered) assert.ok(accepted.has(r), `the admin filter offers ${r}, which the server ignores`);
});

/* ══ The lie is gone ═══════════════════════════════════════════════════ */

await test('no fallback claims a close was Manual', async () => {
  const { CLOSE_REASON_LABEL, closeReasonLabel } = await app;
  for (const r of ['SOME_NEW_REASON', 'STOP_OUT', 'MARGIN_STOPOUT', 'ADMIN', null, undefined, '']) {
    const label = closeReasonLabel(r);
    assert.notStrictEqual(label, CLOSE_REASON_LABEL.MANUAL, `${r} reads as a manual close`);
    assert.ok(!/^manual$/i.test(label), `${r} reads as "Manual"`);
  }
});

await test('STOP_OUT and MARGIN_STOPOUT stay distinguishable', async () => {
  // The schema keeps them apart on purpose: one wiped the account, the other
  // closed the worst loser while it was still solvent. Labelling both the same
  // would merge two events reports must separate.
  const { closeReasonLabel } = await app;
  assert.notStrictEqual(
    closeReasonLabel('STOP_OUT'),
    closeReasonLabel('MARGIN_STOPOUT'),
    'both liquidation kinds render identically',
  );
});

await test('an unknown reason reads as itself, not as another reason', async () => {
  const { CLOSE_REASON_LABEL, closeReasonLabel } = await app;
  assert.strictEqual(closeReasonLabel('SOME_NEW_REASON'), 'Some new reason');
  // Not anything else that happens to be in the map.
  assert.ok(!Object.values(CLOSE_REASON_LABEL).includes(closeReasonLabel('SOME_NEW_REASON')));
});

await test('a missing reason reads as unknown, not as a manual close', async () => {
  const { closeReasonLabel } = await app;
  for (const empty of [null, undefined, '']) {
    assert.strictEqual(closeReasonLabel(empty), '—');
  }
});

await test('a stop-out is labelled as one', async () => {
  const { closeReasonLabel } = await app;
  assert.strictEqual(closeReasonLabel('STOP_OUT'), 'Stop out');
});

/* ══ One map, not two ══════════════════════════════════════════════════ */

await test('the app keeps one map, and the history screen reads it', () => {
  const history = readMobile('screens/history/HistoryScreen.tsx');
  assert.ok(history.includes("import { closeReasonLabel, ORDER_SIDE } from '@/constants/trading';"), 'the history screen does not use the shared map');
  assert.ok(history.includes('closeReasonLabel(item.closeReason)'), 'the history screen does not label the close reason');
  const home = path.join(MOBILE_SRC, 'constants', 'trading.ts');
  for (const file of appSources()) {
    if (file === home) continue;
    assert.ok(
      !/\bTAKE_PROFIT:\s*['"]/.test(fs.readFileSync(file, 'utf8')),
      `${path.relative(MOBILE_SRC, file)} keeps its own close-reason map`,
    );
  }
});

/* ══ Report ════════════════════════════════════════════════════════════ */

console.log(results.join('\n'));
console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
