/**
 * BTCUSD orders were rejected at random with:
 *
 *     "No market volume — price has not moved between the last two quotes"
 *
 * Run:  node tests/priceLiveness.test.js
 *
 * No network, no database.
 *
 * The guard compared the newest tick against the one before it and refused the
 * moment they matched. That conflated two different things:
 *
 *   • a frozen feed republishing one number — the real danger, and the thing
 *     that actually happened here: gold and silver sat still for DAYS; and
 *   • two consecutive trades at the same price — which on a liquid crypto
 *     pair is not a fault at all.
 *
 * BTCUSD is fed from Binance TRADE EVENTS, so repeated prints are constant. An
 * order landing between two identical prints was refused; the same order a
 * second later filled. It looked like "mobile is broken, web works" — but the
 * guard is server-side and per-instrument, and the two clients send the same
 * market order. It was luck of the tick, both ways.
 *
 * Worse, the write side made it stick: applyTick shifted prevPrice on EVERY
 * tick, so one repeated print overwrote the last genuinely different price
 * with the identical value — and the symbol then looked frozen until the price
 * moved again.
 *
 * Two halves are tested, both on the SHIPPED source:
 *   1. checkPriceLiveness, called directly.
 *   2. applyTick's update pipeline, EXECUTED against a document, so the $cond
 *      branches are proven rather than pattern-matched.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '../src');
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8');

/* ── Capture applyTick's real pipeline ────────────────────────────────
 * The model is stubbed in require.cache BEFORE the service loads, so what is
 * exercised below is the pipeline that ships rather than a copy of it.
 */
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

const {
  applyTick,
  checkPriceLiveness,
  MAX_AGE_MS,
  MAX_UNCHANGED_MS,
} = require('../src/services/priceTick.service');

/** Evaluate the small aggregation subset applyTick uses, against `doc`. */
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

/** Apply the captured pipeline to a document and return the result. */
function runTick(doc, price, at) {
  tickCalls.length = 0;
  applyTick({ _id: 'x' }, price, at);
  const { $set } = tickCalls[0].pipeline[0];
  const out = { ...doc };
  // Every expression reads the ORIGINAL document — which is what Mongo does
  // within one $set stage, and what the shift depends on.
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
const fresh = { feedUpdatedAt: new Date(NOW - 500) };

/* ══ A repeated print is not a frozen feed ═════════════════════════════ */

test('allows two consecutive trades at the same price', () => {
  // Exactly the BTCUSD case: same print, price moved a moment ago.
  const live = checkPriceLiveness(
    { ...fresh, lastPrice: '84630.00', prevPrice: '84630.00', lastChangeAt: new Date(NOW - 2000) },
    NOW,
  );
  assert.deepStrictEqual(live, { ok: true, reason: null, ageMs: 500 });
});

test('the OLD rule refused that same document — the bug, stated', () => {
  const inst = { lastPrice: '84630.00', prevPrice: '84630.00' };
  assert.strictEqual(inst.prevPrice === inst.lastPrice, true, 'old rule would refuse');
  assert.strictEqual(
    checkPriceLiveness({ ...inst, ...fresh, lastChangeAt: new Date(NOW - 2000) }, NOW).ok,
    true,
    'the new rule allows it',
  );
});

/* ══ A genuinely frozen feed is still caught ═══════════════════════════ */

test('refuses once the price has not moved for longer than the limit', () => {
  const live = checkPriceLiveness(
    {
      ...fresh, // the feed is STILL REPORTING — that is the dangerous part
      lastPrice: '2450.00',
      lastChangeAt: new Date(NOW - (MAX_UNCHANGED_MS + 5000)),
    },
    NOW,
  );
  assert.strictEqual(live.ok, false);
  assert.ok(/price has not moved in \d+s/.test(live.reason), live.reason);
});

test('catches the days-long case with room to spare', () => {
  const days = 3 * 24 * 60 * 60 * 1000;
  const live = checkPriceLiveness(
    { ...fresh, lastPrice: '2450.00', lastChangeAt: new Date(NOW - days) },
    NOW,
  );
  assert.strictEqual(live.ok, false);
  assert.ok(MAX_UNCHANGED_MS < days, 'the limit must be well under the real incident');
});

test('still refuses a stale feed on freshness alone', () => {
  const live = checkPriceLiveness(
    {
      feedUpdatedAt: new Date(NOW - (MAX_AGE_MS + 1000)),
      lastPrice: '1',
      lastChangeAt: new Date(NOW - 100),
    },
    NOW,
  );
  assert.strictEqual(live.ok, false);
  assert.ok(/old \(max/.test(live.reason), live.reason);
});

test('still refuses an instrument that has never had a tick', () => {
  assert.deepStrictEqual(checkPriceLiveness({ lastPrice: '1' }, NOW), {
    ok: false,
    reason: 'No live market data for this symbol yet',
    ageMs: null,
  });
});

/* ══ No change clock yet ═══════════════════════════════════════════════ */

test('an instrument with no change clock is allowed, so a gap cannot halt trading', () => {
  // Same carve-out the freshness note describes: after a deploy an instrument
  // has no lastChangeAt until its first tick lands.
  assert.strictEqual(
    checkPriceLiveness({ ...fresh, lastPrice: '1', prevPrice: '1' }, NOW).ok,
    true,
  );
});

test('and the old equality rule is NOT kept as a fallback', () => {
  // Carrying it forward would keep the bug alive for every instrument still
  // holding a pre-fix prevPrice === lastPrice.
  const code = read('services/priceTick.service.js')
    .split('\n')
    .filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*'))
    .join('\n');
  assert.ok(
    !/String\(prev\) === String\(instrument\.lastPrice\)/.test(code),
    'the equality check is still there',
  );
});

/* ══ applyTick keeps the change clock honest ═══════════════════════════ */

const AT = new Date(NOW);
const BEFORE = {
  lastPrice: '84630.00',
  lastPriceUpdatedAt: new Date(NOW - 1000),
  prevPrice: '84620.00',
  prevPriceUpdatedAt: new Date(NOW - 3000),
  lastChangeAt: new Date(NOW - 1000),
};

test('stamps the clock when the price moves', () => {
  const after = runTick(BEFORE, '84631.00', AT);
  assert.strictEqual(after.lastPrice, '84631.00');
  assert.strictEqual(after.lastChangeAt, AT);
  assert.strictEqual(after.prevPrice, '84630.00', 'the previous tick still shifts');
});

test('leaves the clock alone when the price repeats', () => {
  const after = runTick(BEFORE, '84630.00', AT);
  assert.deepStrictEqual(after.lastChangeAt, BEFORE.lastChangeAt);
});

test('does NOT destroy the last different price on a repeat', () => {
  // This is what made a healthy feed look frozen: the old pipeline shifted
  // unconditionally, so one repeated print overwrote prevPrice with the
  // identical value and the guard refused until the next move.
  const after = runTick(BEFORE, '84630.00', AT);
  assert.strictEqual(after.prevPrice, '84620.00');
  assert.notStrictEqual(after.prevPrice, after.lastPrice);
});

test('still proves the feed is alive on a repeat', () => {
  // A flat-but-live symbol must be able to show it is live, or the freshness
  // check would condemn it.
  assert.strictEqual(runTick(BEFORE, '84630.00', AT).feedUpdatedAt, AT);
});

test('a repeated print stays tradeable — the whole fix, end to end', () => {
  const after = runTick(BEFORE, '84630.00', AT);
  assert.strictEqual(checkPriceLiveness(after, NOW + 100).ok, true);
});

/* ══ The feeds agree with the service ══════════════════════════════════ */

test('upstox stamps the clock on its own inline write', () => {
  // It cannot call applyTick (bulkWrite forbids it), so it has to match by
  // hand — and a feed that does not leaves its instruments looking frozen.
  assert.ok(read('services/upstoxFeed.js').includes('lastChangeAt: now,'));
});

test('upstox does not stamp it when nothing moved', () => {
  const src = read('services/upstoxFeed.js');
  const branch = src.slice(
    src.indexOf('if (priceStr === String(i.lastPrice))'),
    src.indexOf('// Aggregation-pipeline update'),
  );
  // Comments stripped first: this branch EXPLAINS lastChangeAt, and a guard
  // that cannot tell a note from the code it describes fires on its own
  // documentation.
  const code = branch.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.ok(code.includes('feedUpdatedAt: now'), 'liveness must still be stamped');
  assert.ok(!code.includes('lastChangeAt'), 'nothing moved, so nothing to stamp');
});

test('the model carries the field the guard reads', () => {
  assert.ok(read('models/Instrument.js').includes('lastChangeAt: { type: Date, default: null }'));
});

/* ══ Teeth ═════════════════════════════════════════════════════════════ */

test('FAILS against the old code — proving this test has teeth', () => {
  // The shipped-before pipeline: shift on every tick, no change clock.
  const oldTick = (doc, price, at) => ({
    ...doc,
    prevPrice: doc.lastPrice,
    prevPriceUpdatedAt: doc.lastPriceUpdatedAt,
    lastPrice: String(price),
    lastPriceUpdatedAt: at,
    feedUpdatedAt: at,
  });
  // The shipped-before guard.
  const oldGuard = (i) => !(i.prevPrice != null && String(i.prevPrice) === String(i.lastPrice));

  const afterRepeat = oldTick(BEFORE, '84630.00', AT);
  assert.strictEqual(oldGuard(afterRepeat), false, 'the old code refused a repeated print');

  // The same input, through the shipped code, is tradeable.
  assert.strictEqual(checkPriceLiveness(runTick(BEFORE, '84630.00', AT), NOW + 100).ok, true);
});

/* ══ Report ════════════════════════════════════════════════════════════ */

console.log(results.join('\n'));
console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
