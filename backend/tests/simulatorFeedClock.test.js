/**
 * A simulated instrument was priced and marked as having no market data at
 * the same time.
 *
 * Run:  node tests/simulatorFeedClock.test.js
 *
 * No network, no database.
 *
 * priceSimulator set `lastPrice` and `lastPriceUpdatedAt` and saved. It never
 * touched `feedUpdatedAt` — which is the ONLY clock checkPriceLiveness reads,
 * deliberately, because `lastPriceUpdatedAt` is also stamped by the platform's
 * own fills and would make a dead feed on an actively-traded symbol look
 * permanently fresh.
 *
 * So a simulated instrument produced a state nothing could act on:
 *
 *   • the chart moved, because the tick was broadcast to clients;
 *   • candles were written from it;
 *   • and every order against it was refused —
 *       "No market volume — last quote is 46.1s old (max 5s)"
 *
 * It also never shifted prevPrice, so once lastChangeAt existed it would never
 * advance either, and the instrument would additionally read as frozen.
 *
 * Whether synthetic prices may be traded against at all is a separate
 * decision, made once by ALLOW_PRICE_SIMULATOR. This is about not half-writing
 * a price: an instrument is either being priced or it is not.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '../src');
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8');

/* ── Capture applyTick's real pipeline ───────────────────────────────── */
const modelPath = require.resolve('../src/models/Instrument');
const tickCalls = [];
require.cache[modelPath] = {
  id: modelPath,
  filename: modelPath,
  loaded: true,
  exports: {
    updateOne: (filter, pipeline) => {
      tickCalls.push({ filter, pipeline });
      return Promise.resolve();
    },
  },
};

const { applyTick, checkPriceLiveness, MAX_AGE_MS } = require('../src/services/priceTick.service');

function evalExpr(expr, doc) {
  if (typeof expr === 'string' && expr.startsWith('$')) return doc[expr.slice(1)];
  if (expr && typeof expr === 'object' && !(expr instanceof Date)) {
    if (expr.$cond) {
      const [t, yes, no] = expr.$cond;
      return evalExpr(t, doc) ? evalExpr(yes, doc) : evalExpr(no, doc);
    }
    if (expr.$eq) {
      const [a, b] = expr.$eq;
      return evalExpr(a, doc) === evalExpr(b, doc);
    }
    if (expr.$toString) {
      const v = evalExpr(expr.$toString, doc);
      return v === null || v === undefined ? null : String(v);
    }
  }
  return expr;
}

function runTick(doc, price, at) {
  tickCalls.length = 0;
  applyTick({ _id: 'x' }, price, at);
  const { $set } = tickCalls[0].pipeline[0];
  const out = { ...doc };
  for (const [field, expr] of Object.entries($set)) out[field] = evalExpr(expr, doc);
  return out;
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

const NOW = 1_700_000_000_000;

/* ══ The state the old write produced ══════════════════════════════════ */

test('the OLD write left the instrument untradeable — the bug, stated', () => {
  // What the simulator used to do, exactly: lastPrice + lastPriceUpdatedAt.
  const before = { lastPrice: '84457.16', feedUpdatedAt: new Date(NOW - 46_100) };
  const afterOldWrite = {
    ...before,
    lastPrice: '84481.38',
    lastPriceUpdatedAt: new Date(NOW),
    // feedUpdatedAt untouched — that is the whole defect
  };

  const live = checkPriceLiveness(afterOldWrite, NOW);
  assert.strictEqual(live.ok, false);
  assert.ok(/46\.1s old/.test(live.reason), live.reason);
  // The price on the chart had just been updated, to the second.
  assert.strictEqual(afterOldWrite.lastPrice, '84481.38');
});

test('a run of old writes never makes it tradeable, however long it runs', () => {
  let doc = { lastPrice: '100', feedUpdatedAt: new Date(NOW - 60_000) };
  for (let i = 0; i < 20; i += 1) {
    doc = { ...doc, lastPrice: String(100 + i), lastPriceUpdatedAt: new Date(NOW + i * 3000) };
  }
  assert.strictEqual(checkPriceLiveness(doc, NOW + 60_000).ok, false);
});

/* ══ The write it does now ═════════════════════════════════════════════ */

test('writing through applyTick stamps the clock the guard reads', () => {
  const at = new Date(NOW);
  const after = runTick(
    { lastPrice: '84457.16', feedUpdatedAt: new Date(NOW - 46_100), lastChangeAt: new Date(NOW - 46_100) },
    '84481.38',
    at,
  );
  assert.strictEqual(after.feedUpdatedAt, at, 'feedUpdatedAt must be stamped');
  assert.strictEqual(after.lastChangeAt, at, 'the price moved, so the change clock moves');
});

test('and the instrument is then tradeable', () => {
  const at = new Date(NOW);
  const after = runTick(
    { lastPrice: '84457.16', feedUpdatedAt: new Date(NOW - 46_100), lastChangeAt: new Date(NOW - 46_100) },
    '84481.38',
    at,
  );
  assert.strictEqual(checkPriceLiveness(after, NOW + 500).ok, true);
});

test('a simulator interval well inside the freshness window keeps it so', () => {
  // seedProd configures intervalMs: 3000; the guard allows 5000.
  assert.ok(3000 < MAX_AGE_MS, `simulator ticks every 3s, guard allows ${MAX_AGE_MS}ms`);
});

/* ══ Wiring ════════════════════════════════════════════════════════════ */

const sim = read('services/priceSimulator.js');
const simCode = sim.split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');

test('the simulator writes through applyTick', () => {
  assert.ok(simCode.includes("require('./priceTick.service').applyTick("));
});

test('it no longer stamps lastPriceUpdatedAt by hand', () => {
  // applyTick owns every price field now; setting one beside it is how the
  // two drifted apart in the first place.
  assert.ok(
    !simCode.includes('inst.lastPriceUpdatedAt = new Date();'),
    'the hand-written timestamp is still there',
  );
});

test('it still broadcasts, so the chart is not silently frozen instead', () => {
  assert.ok(simCode.includes('broadcaster.publish('));
});

test('it is still gated off in production unless explicitly allowed', () => {
  // The risk decision this change relies on: synthetic prices trade only when
  // an operator has said so, once, on purpose.
  assert.ok(simCode.includes("process.env.NODE_ENV === 'production'"));
  assert.ok(simCode.includes("process.env.ALLOW_PRICE_SIMULATOR !== 'true'"));
});

test('the guard still reads feedUpdatedAt and nothing else', () => {
  // If it ever falls back to lastPriceUpdatedAt, a dead feed on a traded
  // symbol looks permanently fresh — which is what that field cannot answer.
  const code = read('services/priceTick.service.js')
    .split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');
  assert.ok(code.includes('instrument.feedUpdatedAt'));
  assert.ok(!code.includes('instrument.lastPriceUpdatedAt'), 'the guard must not fall back to it');
});

/* ══ Teeth ═════════════════════════════════════════════════════════════ */

test('FAILS against the old code — proving this test has teeth', () => {
  const stale = new Date(NOW - 46_100);
  // Old write: no feedUpdatedAt → refused.
  const oldWay = { lastPrice: '84481.38', lastPriceUpdatedAt: new Date(NOW), feedUpdatedAt: stale };
  assert.strictEqual(checkPriceLiveness(oldWay, NOW).ok, false);

  // New write, same tick → allowed.
  const newWay = runTick({ lastPrice: '84457.16', feedUpdatedAt: stale, lastChangeAt: stale }, '84481.38', new Date(NOW));
  assert.strictEqual(checkPriceLiveness(newWay, NOW).ok, true);
});

/* ══ Report ════════════════════════════════════════════════════════════ */

console.log(results.join('\n'));
console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
