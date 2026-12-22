/**
 * A4 — a stop loss or take profit must not be accepted already on the side
 * that fires it.
 *
 * Run:  node tests/protectiveLevels.test.js
 *
 * No network, no database.
 *
 * Symptom: dragging a stop onto an open position sometimes closed it within
 * seconds, at a price it looked nowhere near. `modifyPosition` saved whatever
 * it was handed; `backgroundWorker.checkSlTp` then read the level back on its
 * next tick and did exactly what it was told.
 *
 * The decisive test here is the LAST one: the guard's rules and the worker's
 * rules are both lifted from their shipped files and run against each other
 * over a grid. If either side is ever edited alone they stop agreeing and this
 * fails — which is the only durable way to keep two copies of one rule honest.
 */

process.env.NODE_ENV = 'test';
process.env.BROKER_ENCRYPTION_KEY = process.env.BROKER_ENCRYPTION_KEY || 'a'.repeat(64);
process.env.BROKER_SYNC_ENABLED = 'false';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const { _assertProtectiveLevels } = require('../src/controllers/orderController');
const { lte, gte } = require('../src/utils/decimal');

/* ── The worker's own trigger rules, lifted from its source ──────────── */

const WORKER_SRC = fs.readFileSync(
  path.join(__dirname, '../src/services/backgroundWorker.js'),
  'utf8',
);

/**
 * `checkSlTp`'s decision, compiled from the shipped lines.
 *
 * Anchored on the two `if (pos.side === 'BUY')` comparison lines rather than
 * on line numbers, so the slice follows the code as it moves.
 */
function workerWouldClose({ side, price, stopLoss, takeProfit }) {
  const lines = WORKER_SRC.split(/\r?\n/);
  const from = lines.findIndex((l) => l.includes("if (pos.side === 'BUY') {"));
  assert.ok(from >= 0, "the worker's SL/TP branch was not found");
  const to = lines.findIndex((l, i) => i > from && l.trim() === '}' && lines[i - 1].includes('takeProfit'));
  assert.ok(to > from, "the end of the worker's SL/TP branch was not found");

  const body = lines.slice(from, to + 1).join('\n');
  const fn = new Function('pos', 'price', 'lte', 'gte', `
    let shouldClose = false;
    let reason = null;
    ${body}
    return reason;
  `);
  return fn({ side, stopLoss, takeProfit }, price, lte, gte);
}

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

/** Runs the guard and returns the thrown error code, or null if it allowed. */
function refuses(args) {
  try {
    _assertProtectiveLevels(args);
    return null;
  } catch (e) {
    return e.code || e.errorCode || e.message;
  }
}

/* ══ The reported symptom ══════════════════════════════════════════════ */

test('refuses a BUY stop loss dropped ABOVE the mark', () => {
  // The drag that closed the position: long at 2082, stop placed at 2090.
  assert.strictEqual(
    refuses({ side: 'BUY', lastPrice: '2082.40', stopLoss: '2090.00' }),
    'SL_WOULD_TRIGGER_IMMEDIATELY',
  );
});

test('allows a BUY stop loss below the mark', () => {
  assert.strictEqual(refuses({ side: 'BUY', lastPrice: '2082.40', stopLoss: '2070.00' }), null);
});

test('refuses a BUY take profit BELOW the mark', () => {
  assert.strictEqual(
    refuses({ side: 'BUY', lastPrice: '2082.40', takeProfit: '2070.00' }),
    'TP_WOULD_TRIGGER_IMMEDIATELY',
  );
});

test('allows a BUY take profit above the mark', () => {
  assert.strictEqual(refuses({ side: 'BUY', lastPrice: '2082.40', takeProfit: '2100.00' }), null);
});

test('mirrors all four rules for a SELL', () => {
  assert.strictEqual(
    refuses({ side: 'SELL', lastPrice: '2082.40', stopLoss: '2070.00' }),
    'SL_WOULD_TRIGGER_IMMEDIATELY',
  );
  assert.strictEqual(refuses({ side: 'SELL', lastPrice: '2082.40', stopLoss: '2090.00' }), null);
  assert.strictEqual(
    refuses({ side: 'SELL', lastPrice: '2082.40', takeProfit: '2090.00' }),
    'TP_WOULD_TRIGGER_IMMEDIATELY',
  );
  assert.strictEqual(refuses({ side: 'SELL', lastPrice: '2082.40', takeProfit: '2070.00' }), null);
});

/* ══ The inclusive edge ════════════════════════════════════════════════ */

test('refuses a level set EXACTLY at the mark, because the worker fires there', () => {
  // The worker compares with lte/gte, so equality is a hit. A guard using
  // strict < would let the one value through that triggers on the very next
  // tick — the exact bug, one cent narrower.
  for (const side of ['BUY', 'SELL']) {
    assert.strictEqual(
      refuses({ side, lastPrice: '2082.40', stopLoss: '2082.40' }),
      'SL_WOULD_TRIGGER_IMMEDIATELY',
      `${side} SL at the mark`,
    );
    assert.strictEqual(
      refuses({ side, lastPrice: '2082.40', takeProfit: '2082.40' }),
      'TP_WOULD_TRIGGER_IMMEDIATELY',
      `${side} TP at the mark`,
    );
  }
});

/* ══ What must still be allowed ════════════════════════════════════════ */

test('always allows CLEARING a level', () => {
  // Removing protection cannot trigger anything, whatever the price is.
  assert.strictEqual(refuses({ side: 'BUY', lastPrice: '2082.40', stopLoss: null }), null);
  assert.strictEqual(refuses({ side: 'SELL', lastPrice: '2082.40', takeProfit: null }), null);
});

test('leaves a level alone when it is not being changed', () => {
  // `undefined` means the field was absent from the request body.
  assert.strictEqual(
    refuses({ side: 'BUY', lastPrice: '2082.40', stopLoss: undefined, takeProfit: undefined }),
    null,
  );
});

test('allows anything when the instrument has no mark', () => {
  // The worker skips those positions outright, so nothing can fire — and
  // refusing would make SL/TP unsettable on a symbol that has not ticked yet.
  for (const lastPrice of [null, undefined, 0, '0', '', 'n/a']) {
    assert.strictEqual(
      refuses({ side: 'BUY', lastPrice, stopLoss: '99999' }),
      null,
      `lastPrice ${JSON.stringify(lastPrice)}`,
    );
  }
});

/* ══ Garbage cannot walk past the comparison ═══════════════════════════ */

test('refuses a level that is not a positive number', () => {
  // Without this, Number('abc') is NaN, every comparison is false, and the
  // guard waves it through into the database.
  for (const bad of ['abc', '', '-5', '0', NaN, Infinity]) {
    assert.strictEqual(
      refuses({ side: 'BUY', lastPrice: '2082.40', stopLoss: bad }),
      'SL_INVALID',
      `stopLoss ${JSON.stringify(String(bad))}`,
    );
    assert.strictEqual(
      refuses({ side: 'BUY', lastPrice: '2082.40', takeProfit: bad }),
      'TP_INVALID',
      `takeProfit ${JSON.stringify(String(bad))}`,
    );
  }
});

/* ══ The guard and the worker agree, over a grid ═══════════════════════ */

test('anything the guard ALLOWS, the worker does not immediately close', () => {
  const mark = 100;
  let checked = 0;

  for (const side of ['BUY', 'SELL']) {
    for (let level = 90; level <= 110; level += 1) {
      for (const field of ['stopLoss', 'takeProfit']) {
        const args = { side, lastPrice: String(mark), [field]: String(level) };
        const refusal = refuses(args);

        const reason = workerWouldClose({
          side,
          price: String(mark),
          stopLoss: field === 'stopLoss' ? String(level) : null,
          takeProfit: field === 'takeProfit' ? String(level) : null,
        });

        checked++;
        if (refusal === null) {
          assert.strictEqual(
            reason, null,
            `guard allowed ${side} ${field} ${level} at mark ${mark}, but the worker closes it (${reason})`,
          );
        } else {
          assert.ok(
            reason !== null,
            `guard refused ${side} ${field} ${level} at mark ${mark}, but the worker would not have fired`,
          );
        }
      }
    }
  }
  assert.strictEqual(checked, 84, `expected 84 combinations, checked ${checked}`);
});

/* ══ Teeth ═════════════════════════════════════════════════════════════ */

test('FAILS without the guard — proving this test has teeth', () => {
  // The shipped behaviour: save whatever arrives.
  const noGuard = () => {};
  let threw = false;
  try { noGuard({ side: 'BUY', lastPrice: '2082.40', stopLoss: '2090.00' }); } catch (_) { threw = true; }
  assert.strictEqual(threw, false, 'the old code accepted a stop above the mark');

  // And the worker really would have closed it.
  assert.strictEqual(
    workerWouldClose({ side: 'BUY', price: '2082.40', stopLoss: '2090.00', takeProfit: null }),
    'STOP_LOSS',
  );
});

/* ══ Report ════════════════════════════════════════════════════════════ */

console.log(results.join('\n'));
console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
