/**
 * Alerts — when they fire.
 *
 * Run:  node tests/alertEval.test.js
 *
 * No network, no database. utils/alertEval is pure: bars and a state in,
 * a decision and the next state out.
 *
 * What must hold:
 *   • the server's indicator maths gives the numbers the app's chart draws
 *     (mobile/src/charts/indicators is loaded and compared, one series per
 *     test). CCI, Williams %R and VWAP have no indicator on the app's chart,
 *     so there is nothing to compare them with;
 *   • a crossing fires on an actual cross after the alert was armed — never
 *     on the first look, never twice for one bar on a per-bar trigger;
 *   • "Once per bar close" never looks at the forming bar, and never judges
 *     a bar that closed before the alert existed;
 *   • channels, moving %, multiple conditions and series-vs-series work.
 */
const assert = require('assert');
const ev = require('../src/utils/alertEval');
const spec = require('../src/utils/alertSpec');
const { importMobile } = require('./helpers/mobileSource');

let passed = 0;
let failed = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

const MIN = 60000;
const T0 = Date.UTC(2026, 9, 16, 9, 0, 0);
/** Bars from closes: one per minute starting T0. */
const barsOf = (closes, volumes = []) => closes.map((c, i) => ({
  t: T0 + i * MIN, open: c, high: c + 0.5, low: c - 0.5, close: c, volume: volumes[i] ?? 10,
}));
const cond = (c) => spec.normalizeCondition(c, 0);
const mk = (conditions, trigger = 'ONCE') => ({ conditions: conditions.map(cond), trigger });

console.log('alertEval');

/* ── The server's numbers are the chart's ───────────────────────────── */

// A deterministic wiggly series, as the server's bars and as the chart's candles.
const CLOSES = Array.from({ length: 120 }, (_, i) => 100 + 10 * Math.sin(i / 5) + (i % 7) * 0.3);
const BARS = CLOSES.map((c, i) => ({ t: T0 + i * MIN, open: c, high: c + 1, low: c - 1, close: c, volume: 5 + (i % 3) }));
const CANDLES = BARS.map((b) => ({ time: b.t / 1000, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume }));
const chart = importMobile('charts/indicators/index.ts');

/** One line the app's chart draws, aligned to the bars (null while it warms up). */
const chartLine = async (id, params, key) => {
  const line = (await chart).getIndicator(id).compute(CANDLES, params).series.find((s) => s.key === key);
  assert.ok(line, `the chart's ${id} draws no ${key} line`);
  const at = new Map(line.points.map((p) => [p.time, p.value]));
  return CANDLES.map((c) => (at.has(c.time) ? at.get(c.time) : null));
};

const sameLine = (server, drawn) => {
  assert.strictEqual(server.length, drawn.length);
  for (let i = 0; i < server.length; i++) {
    if (server[i] == null || drawn[i] == null) {
      assert.strictEqual(server[i] == null, drawn[i] == null, `bar ${i}: server ${server[i]}, chart ${drawn[i]}`);
      continue;
    }
    assert.ok(Math.abs(server[i] - drawn[i]) < 1e-9, `bar ${i}: server ${server[i]}, chart ${drawn[i]}`);
  }
};

// [what an alert watches, the same line on the chart: indicator, params, line]
const ON_THE_CHART = [
  [{ id: 'RSI', period: 14 }, ['rsi', { period: 14 }, 'rsi']],
  [{ id: 'EMA', period: 20 }, ['ema', { period: 20 }, 'ema']],
  [{ id: 'SMA', period: 20 }, ['sma', { period: 20 }, 'sma']],
  [{ id: 'MACD', output: 'signal', fast: 12, slow: 26, signal: 9 }, ['macd', { fast: 12, slow: 26, signal: 9 }, 'signal']],
  [{ id: 'BB', output: 'lower', period: 20, stddev: 2 }, ['bollinger', { period: 20, deviation: 2 }, 'lower']],
  [{ id: 'STOCH', output: 'd', kPeriod: 14, dPeriod: 3 }, ['stochastic', { kPeriod: 14, dPeriod: 3 }, 'd']],
  [{ id: 'ATR', period: 14 }, ['atr', { period: 14 }, 'atr']],
];

for (const [series, [id, params, key]] of ON_THE_CHART) {
  test(`${spec.describeSeries(series)} is the app chart's ${id} ${key} line`, async () => {
    sameLine(ev.seriesValues(series, BARS), await chartLine(id, params, key));
  });
}

test('crossing: the first look only learns; a real cross fires', () => {
  const s = mk([{ operator: 'CROSSING', value: 100 }]);
  let r = ev.evaluate({ spec: s, bars: barsOf([105]), tfMs: MIN, now: T0 + 10e3, state: {} });
  assert.strictEqual(r.fired, false, 'already above at creation is not a cross');
  r = ev.evaluate({ spec: s, bars: barsOf([101]), tfMs: MIN, now: T0 + 20e3, state: r.state });
  assert.strictEqual(r.fired, false);
  r = ev.evaluate({ spec: s, bars: barsOf([99]), tfMs: MIN, now: T0 + 30e3, state: r.state });
  assert.strictEqual(r.fired, true, 'crossed down through 100');
  assert.strictEqual(r.value, 99);
});

test('crossing up ignores a cross down, and touching the level counts', () => {
  const s = mk([{ operator: 'CROSSING_UP', value: 100 }]);
  let r = ev.evaluate({ spec: s, bars: barsOf([101]), tfMs: MIN, now: T0, state: {} });
  r = ev.evaluate({ spec: s, bars: barsOf([99]), tfMs: MIN, now: T0 + 1, state: r.state });
  assert.strictEqual(r.fired, false, 'that was down');
  r = ev.evaluate({ spec: s, bars: barsOf([100]), tfMs: MIN, now: T0 + 2, state: r.state });
  assert.strictEqual(r.fired, true, 'from below to exactly 100');
});

test('greater than fires on the first look', () => {
  const r = ev.evaluate({ spec: mk([{ operator: 'GREATER_THAN', value: 100 }]), bars: barsOf([101]), tfMs: MIN, now: T0, state: {} });
  assert.strictEqual(r.fired, true);
});

test('once per bar: not twice in a bar, again in the next', () => {
  const s = mk([{ operator: 'GREATER_THAN', value: 100 }], 'ONCE_PER_BAR');
  let r = ev.evaluate({ spec: s, bars: barsOf([101]), tfMs: MIN, now: T0 + 5e3, state: {} });
  assert.strictEqual(r.fired, true);
  r = ev.evaluate({ spec: s, bars: barsOf([102]), tfMs: MIN, now: T0 + 30e3, state: r.state });
  assert.strictEqual(r.fired, false, 'same bar');
  r = ev.evaluate({ spec: s, bars: barsOf([101, 103]), tfMs: MIN, now: T0 + MIN + 5e3, state: r.state });
  assert.strictEqual(r.fired, true, 'next bar');
});

test('once per minute throttles', () => {
  const s = mk([{ operator: 'GREATER_THAN', value: 100 }], 'ONCE_PER_MINUTE');
  let r = ev.evaluate({ spec: s, bars: barsOf([101]), tfMs: MIN, now: T0, state: {} });
  assert.strictEqual(r.fired, true);
  r = ev.evaluate({ spec: s, bars: barsOf([101]), tfMs: MIN, now: T0 + 59e3, state: r.state });
  assert.strictEqual(r.fired, false);
  r = ev.evaluate({ spec: s, bars: barsOf([101]), tfMs: MIN, now: T0 + 60e3, state: r.state });
  assert.strictEqual(r.fired, true);
});

test('once per bar close: judges the closed bar, once, and never the forming one', () => {
  const s = mk([{ operator: 'CROSSING_UP', value: 100 }], 'ONCE_PER_BAR_CLOSE');
  // Bars: 98 (closed), 101 (closed at T0+2m), forming 95.
  const bars = barsOf([98, 101, 95]);
  const now = T0 + 2 * MIN + 10e3;
  let r = ev.evaluate({ spec: s, bars, tfMs: MIN, now, armedAt: T0, state: {} });
  assert.strictEqual(r.fired, true, '98 → 101 closed above');
  assert.strictEqual(r.barTime, T0 + MIN);
  r = ev.evaluate({ spec: s, bars, tfMs: MIN, now: now + 20e3, armedAt: T0, state: r.state });
  assert.strictEqual(r.fired, false, 'same closed bar is not judged twice');
  // A wick above 100 in the forming bar that comes back does not count.
  const wick = barsOf([98, 99, 104]);
  r = ev.evaluate({ spec: s, bars: wick, tfMs: MIN, now: T0 + 2 * MIN + 1, armedAt: T0, state: {} });
  assert.strictEqual(r.fired, false);
});

test('once per bar close: a bar that closed before the alert existed is ignored', () => {
  const s = mk([{ operator: 'CROSSING_UP', value: 100 }], 'ONCE_PER_BAR_CLOSE');
  const bars = barsOf([98, 101, 101]);
  const r = ev.evaluate({ spec: s, bars, tfMs: MIN, now: T0 + 2 * MIN + 5e3, armedAt: T0 + 2 * MIN + 1e3, state: {} });
  assert.strictEqual(r.fired, false);
});

test('once per bar close: a restart cannot fire the same bar again', () => {
  const s = mk([{ operator: 'CROSSING_UP', value: 100 }], 'ONCE_PER_BAR_CLOSE');
  const bars = barsOf([98, 101, 101]);
  const r = ev.evaluate({ spec: s, bars, tfMs: MIN, now: T0 + 2 * MIN + 5e3, armedAt: T0, state: { lastFiredBar: T0 + MIN } });
  assert.strictEqual(r.fired, false);
});

test('channels: entering, exiting, inside, outside', () => {
  const ch = (operator) => mk([{ operator, lower: 100, upper: 110 }], 'ONCE_PER_MINUTE');
  const seq = (operator, closes) => {
    let state = {};
    const out = [];
    closes.forEach((c, i) => {
      const r = ev.evaluate({ spec: ch(operator), bars: barsOf([c]), tfMs: MIN, now: T0 + i * 61e3, state });
      state = r.state;
      out.push(r.fired);
    });
    return out;
  };
  assert.deepStrictEqual(seq('ENTERING_CHANNEL', [95, 105, 106]), [false, true, false]);
  assert.deepStrictEqual(seq('EXITING_CHANNEL', [105, 111, 112]), [false, true, false]);
  assert.deepStrictEqual(seq('INSIDE_CHANNEL', [95, 105]), [false, true]);
  assert.deepStrictEqual(seq('OUTSIDE_CHANNEL', [105, 120]), [false, true]);
});

test('moving up 2% within 3 bars', () => {
  const s = mk([{ operator: 'MOVING_UP_PCT', value: 2, bars: 3 }]);
  assert.strictEqual(ev.evaluate({ spec: s, bars: barsOf([100, 100.5, 101, 101.9]), tfMs: MIN, now: T0, state: {} }).fired, false);
  assert.strictEqual(ev.evaluate({ spec: s, bars: barsOf([100, 100.5, 101, 102]), tfMs: MIN, now: T0, state: {} }).fired, true);
  const down = mk([{ operator: 'MOVING_DOWN', value: 5, bars: 1 }]);
  assert.strictEqual(ev.evaluate({ spec: down, bars: barsOf([100, 94]), tfMs: MIN, now: T0, state: {} }).fired, true);
});

test('all conditions must hold together', () => {
  const s = mk([{ operator: 'GREATER_THAN', value: 100 }, { left: { id: 'VOLUME' }, operator: 'GREATER_THAN', value: 50 }]);
  assert.strictEqual(ev.evaluate({ spec: s, bars: barsOf([101], [10]), tfMs: MIN, now: T0, state: {} }).fired, false);
  assert.strictEqual(ev.evaluate({ spec: s, bars: barsOf([101], [60]), tfMs: MIN, now: T0, state: {} }).fired, true);
});

test('series against series: a fast average crossing a slow one', () => {
  const s = mk([{ left: { id: 'SMA', period: 2 }, operator: 'CROSSING_UP', rightKind: 'SERIES', right: { id: 'SMA', period: 4 } }]);
  const closes = [10, 10, 10, 10, 9, 8];
  let r = ev.evaluate({ spec: s, bars: barsOf(closes), tfMs: MIN, now: T0, state: {} });
  assert.strictEqual(r.fired, false, 'fast below slow');
  r = ev.evaluate({ spec: s, bars: barsOf([...closes, 14]), tfMs: MIN, now: T0 + 1, state: r.state });
  assert.strictEqual(r.fired, true, 'fast jumped above slow');
});

test('an indicator still warming up never fires', () => {
  const s = mk([{ left: { id: 'RSI', period: 14 }, operator: 'GREATER_THAN', value: -1 }]);
  assert.strictEqual(ev.evaluate({ spec: s, bars: barsOf([1, 2, 3]), tfMs: MIN, now: T0, state: {} }).fired, false);
});

test('bars from stored candles: the live price updates the forming bar or opens it', () => {
  const desc = [
    { openTime: new Date(T0 + MIN), open: '101', high: '102', low: '100', close: '101', volume: '3' },
    { openTime: new Date(T0), open: '100', high: '101', low: '99', close: '100', volume: '2' },
  ];
  let bars = ev.barsFromCandles(desc, { livePrice: 103, now: T0 + MIN + 30e3, tfMs: MIN });
  assert.strictEqual(bars.length, 2);
  assert.deepStrictEqual(bars[1], { t: T0 + MIN, open: 101, high: 103, low: 100, close: 103, volume: 3 });
  bars = ev.barsFromCandles(desc, { livePrice: 99, now: T0 + 2 * MIN + 1, tfMs: MIN });
  assert.strictEqual(bars.length, 3);
  assert.deepStrictEqual(bars[2], { t: T0 + 2 * MIN, open: 99, high: 99, low: 99, close: 99, volume: 0 });
});

test('price-only alerts need no candles; indicators say how many they need', () => {
  assert.strictEqual(ev.priceOnly(mk([{ operator: 'CROSSING', value: 1 }])), true);
  assert.strictEqual(ev.priceOnly(mk([{ operator: 'CROSSING', value: 1 }], 'ONCE_PER_BAR_CLOSE')), false);
  assert.strictEqual(ev.priceOnly(mk([{ operator: 'MOVING_UP', value: 1, bars: 2 }])), false);
  assert.strictEqual(ev.priceOnly(mk([{ left: { id: 'VOLUME' }, operator: 'CROSSING', value: 1 }])), false);
  assert.strictEqual(ev.lookbackFor(mk([{ left: { id: 'RSI', period: 14 }, operator: 'CROSSING', value: 30 }]), MIN), 58);
  assert.strictEqual(ev.lookbackFor(mk([{ left: { id: 'VWAP' }, operator: 'CROSSING', value: 30 }]), MIN), 1442);
  assert.strictEqual(ev.lookbackFor(mk([{ left: { id: 'EMA', period: 400 }, operator: 'CROSSING', value: 30 }]), MIN), 1500);
});

(async () => {
  for (const [name, fn] of tests) {
    try {
      await fn();
      passed += 1;
      console.log(`  ✓ ${name}`);
    } catch (err) {
      failed += 1;
      console.log(`  ✗ ${name}\n      ${err.message.split('\n')[0]}`);
    }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
