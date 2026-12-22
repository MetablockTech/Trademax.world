/**
 * Alerts — the spec: what a request may say, how it is stored, how it reads.
 *
 * Run:  node tests/alertSpec.test.js
 *
 * No network, no database. utils/alertSpec is pure.
 *
 * What must hold:
 *   • the app's hand-kept copy (mobile/src/utils/alertSpec.ts) has the
 *     server's vocabulary and describes a condition in the server's words —
 *     otherwise the app offers choices the server refuses, or shows a summary
 *     the server never produces;
 *   • the old { direction, targetPrice, repeatable } body still creates an
 *     alert that behaves as it used to (email on, never expires);
 *   • every refusal is a 400 with a sentence a user can act on;
 *   • alerts read the way TradingView's do ("BTCUSD Crossing 81,930",
 *     "Volume Crossing 405 on BTCUSD, 1D").
 */
const assert = require('assert');
const spec = require('../src/utils/alertSpec');
const { importMobile } = require('./helpers/mobileSource');

let passed = 0;
let failed = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const NOW = Date.UTC(2026, 9, 16, 10, 0, 0);
const rejects = (body, re) => assert.throws(
  () => spec.normalizeAlertInput(body, { now: NOW }),
  (e) => e.status === 400 && e.code === 'ALERT_INVALID' && re.test(e.message),
);
const price = (operator, value) => ({ left: { id: 'PRICE' }, operator, rightKind: 'VALUE', value });

console.log('alertSpec');

const app = importMobile('utils/alertSpec.ts');
const plain = (v) => JSON.parse(JSON.stringify(v));

test('the app offers exactly the series, operators, triggers and intervals the server accepts', async () => {
  const mobile = await app;
  for (const key of ['SERIES', 'OPERATORS', 'TRIGGERS', 'INTERVALS', 'INTERVAL_LABELS', 'LIMITS', 'DEFAULT_CHANNELS']) {
    assert.deepStrictEqual(plain(mobile[key]), plain(spec[key]), `mobile/src/utils/alertSpec.ts ${key} differs from the server's`);
  }
});

test('the app describes a condition in the server\'s words', async () => {
  const mobile = await app;
  for (const raw of [
    price('CROSSING', 81930),
    { left: { id: 'RSI' }, operator: 'CROSSING_UP', value: 30 },
    { left: { id: 'EMA', period: 9 }, operator: 'CROSSING', rightKind: 'SERIES', right: { id: 'EMA', period: 21 } },
    { left: { id: 'BB', output: 'lower' }, operator: 'GREATER_THAN', rightKind: 'SERIES', right: { id: 'PRICE' } },
    { left: { id: 'MACD', output: 'histogram' }, operator: 'CROSSING_DOWN', value: -0.5 },
    { operator: 'ENTERING_CHANNEL', upper: 82000, lower: 80000 },
    { operator: 'MOVING_UP_PCT', value: 2, bars: 5 },
  ]) {
    const c = spec.normalizeCondition(raw, 0);
    assert.strictEqual(mobile.describeCondition(c), spec.describeCondition(c));
  }
  const vol = [spec.normalizeCondition({ left: { id: 'VOLUME' }, operator: 'CROSSING', value: 405 }, 0)];
  const alert = { symbol: 'BTCUSD', conditions: vol, interval: '1d' };
  assert.strictEqual(mobile.defaultMessage(alert), spec.defaultMessage(alert));
  for (const v of [81930, 1234567.125, -0.5, 0.00001234, 'x']) assert.strictEqual(mobile.fmtNum(v), spec.fmtNum(v));
});

test('old body: ABOVE → Greater Than, one-shot, email on, never expires', () => {
  const n = spec.normalizeAlertInput({ symbol: 'EURUSD', direction: 'ABOVE', targetPrice: '1.10000' }, { now: NOW });
  assert.deepStrictEqual(n.conditions, [price('GREATER_THAN', 1.1)]);
  assert.strictEqual(n.trigger, 'ONCE');
  assert.strictEqual(n.expiresAt, null);
  assert.deepStrictEqual(n.channels, { app: true, toast: true, email: true });
  assert.strictEqual(n.interval, '1m');
});

test('old body: BELOW + repeatable → Less Than, once per minute', () => {
  const n = spec.normalizeAlertInput({ direction: 'BELOW', targetPrice: '1.05', repeatable: true, note: ' support ' }, { now: NOW });
  assert.deepStrictEqual(n.conditions, [price('LESS_THAN', 1.05)]);
  assert.strictEqual(n.trigger, 'ONCE_PER_MINUTE');
  assert.strictEqual(n.note, 'support');
});

test('new body: defaults are 1m, only once, app + toast, a month to expiry', () => {
  const n = spec.normalizeAlertInput({ conditions: [price('CROSSING', '81,930')] }, { now: NOW });
  assert.deepStrictEqual(n.conditions, [price('CROSSING', 81930)]);
  assert.strictEqual(n.interval, '1m');
  assert.strictEqual(n.trigger, 'ONCE');
  assert.deepStrictEqual(n.channels, { app: true, toast: true, email: false });
  assert.strictEqual(n.expiresAt.getTime(), NOW + 30 * 86400000);
  assert.strictEqual(n.message, null);
});

test('series get their defaults and their line', () => {
  const n = spec.normalizeAlertInput({
    conditions: [
      { left: { id: 'rsi' }, operator: 'crossing_up', value: 30 },
      { left: { id: 'MACD', output: 'signal' }, operator: 'GREATER_THAN', value: 0 },
      { left: { id: 'BB' }, operator: 'LESS_THAN', rightKind: 'SERIES', right: { id: 'PRICE' } },
    ],
    interval: '1D',
    trigger: 'once_per_bar_close',
    expiresAt: null,
  }, { now: NOW });
  assert.deepStrictEqual(n.conditions[0].left, { id: 'RSI', period: 14 });
  assert.strictEqual(n.conditions[0].operator, 'CROSSING_UP');
  assert.deepStrictEqual(n.conditions[1].left, { id: 'MACD', output: 'signal', fast: 12, slow: 26, signal: 9 });
  assert.deepStrictEqual(n.conditions[2].left, { id: 'BB', output: 'upper', period: 20, stddev: 2 });
  assert.deepStrictEqual(n.conditions[2].right, { id: 'PRICE' });
  assert.strictEqual(n.interval, '1d');
  assert.strictEqual(n.trigger, 'ONCE_PER_BAR_CLOSE');
  assert.strictEqual(n.expiresAt, null);
});

test('channel bounds are put the right way round', () => {
  const n = spec.normalizeAlertInput({ conditions: [{ operator: 'INSIDE_CHANNEL', upper: 100, lower: 120 }] }, { now: NOW });
  assert.strictEqual(n.conditions[0].upper, 120);
  assert.strictEqual(n.conditions[0].lower, 100);
});

test('refusals say what to fix', () => {
  rejects({ conditions: [] }, /at least one condition/);
  rejects({ conditions: [{ left: { id: 'FOO' }, operator: 'CROSSING', value: 1 }] }, /not something an alert can watch/);
  rejects({ conditions: [{ operator: 'NOPE', value: 1 }] }, /how to compare/);
  rejects({ conditions: [{ operator: 'CROSSING' }] }, /value to compare with/);
  rejects({ conditions: [{ operator: 'CROSSING', value: 'abc' }] }, /value to compare with/);
  rejects({ conditions: [{ operator: 'ENTERING_CHANNEL', upper: 5, lower: 5 }] }, /bounds must differ/);
  rejects({ conditions: [{ operator: 'MOVING_UP', value: 0 }] }, /above zero/);
  rejects({ conditions: [{ operator: 'MOVING_UP', value: 1, bars: 9999 }] }, /bars must be between/);
  rejects({ conditions: [{ left: { id: 'RSI', period: 1 }, operator: 'CROSSING', value: 1 }] }, /Length must be between 2 and 200/);
  rejects({ conditions: [{ left: { id: 'MACD', fast: 30, slow: 26 }, operator: 'CROSSING', value: 0 }] }, /Fast must be shorter/);
  rejects({ conditions: [{ left: { id: 'EMA', period: 9 }, operator: 'CROSSING', rightKind: 'SERIES', right: { id: 'EMA', period: 9 } }] }, /with itself/);
  rejects({ conditions: new Array(6).fill(price('CROSSING', 1)) }, /at most 5 conditions/);
  rejects({ conditions: [price('CROSSING', 1)], interval: '2m' }, /Interval must be one of/);
  rejects({ conditions: [price('CROSSING', 1)], trigger: 'SOMETIMES' }, /how often/);
  rejects({ conditions: [price('CROSSING', 1)], expiresAt: new Date(NOW - 1000).toISOString() }, /in the future/);
  rejects({ conditions: [price('CROSSING', 1)], expiresAt: new Date(NOW + 400 * 86400000).toISOString() }, /at most 365 days/);
  rejects({ conditions: [price('CROSSING', 1)], channels: { app: false, toast: false, email: false } }, /at least one way/);
  rejects({ conditions: [price('CROSSING', 1)], message: 'x'.repeat(501) }, /at most 500/);
  rejects({ direction: 'SIDEWAYS', targetPrice: 1 }, /direction and targetPrice/);
});

test('alerts read the way the screenshots do', () => {
  assert.strictEqual(
    spec.defaultMessage({ symbol: 'BTCUSD', conditions: [price('CROSSING', 81930)], interval: '1m' }),
    'BTCUSD Crossing 81,930',
  );
  assert.strictEqual(
    spec.defaultMessage({ symbol: 'BTCUSD', conditions: [{ left: { id: 'VOLUME' }, operator: 'CROSSING', rightKind: 'VALUE', value: 405 }], interval: '1d' }),
    'Volume Crossing 405 on BTCUSD, 1D',
  );
});

test('every kind of condition has words', () => {
  const d = (c) => spec.describeCondition(spec.normalizeCondition(c, 0));
  assert.strictEqual(d({ left: { id: 'RSI' }, operator: 'CROSSING_UP', value: 30 }), 'RSI(14) Crossing Up 30');
  assert.strictEqual(d({ left: { id: 'EMA', period: 9 }, operator: 'CROSSING', rightKind: 'SERIES', right: { id: 'EMA', period: 21 } }), 'EMA(9) Crossing EMA(21)');
  assert.strictEqual(d({ left: { id: 'BB', output: 'lower' }, operator: 'GREATER_THAN', rightKind: 'SERIES', right: { id: 'PRICE' } }), 'BB(20, 2) Lower Greater Than Price');
  assert.strictEqual(d({ left: { id: 'STOCH' }, operator: 'LESS_THAN', value: 20 }), 'Stoch(14, 3) %K Less Than 20');
  assert.strictEqual(d({ left: { id: 'MACD', output: 'histogram' }, operator: 'CROSSING_DOWN', value: 0 }), 'MACD(12, 26, 9) Histogram Crossing Down 0');
  assert.strictEqual(d({ operator: 'ENTERING_CHANNEL', upper: 82000, lower: 80000 }), 'Price Entering Channel 80,000 to 82,000');
  assert.strictEqual(d({ operator: 'MOVING_UP_PCT', value: 2, bars: 5 }), 'Price Moving Up 2% in 5 bars');
  assert.strictEqual(d({ operator: 'MOVING_DOWN', value: 150, bars: 1 }), 'Price Moving Down 150 in 1 bar');
  assert.strictEqual(
    spec.describeConditions([price('GREATER_THAN', 1.2345), { left: { id: 'RSI', period: 14 }, operator: 'LESS_THAN', rightKind: 'VALUE', value: 30 }]),
    'Price Greater Than 1.2345 and RSI(14) Less Than 30',
  );
});

test('numbers are formatted the same everywhere', () => {
  assert.strictEqual(spec.fmtNum(81930), '81,930');
  assert.strictEqual(spec.fmtNum(1234567.125), '1,234,567.125');
  assert.strictEqual(spec.fmtNum(-0.5), '-0.5');
  assert.strictEqual(spec.fmtNum(0.00001234), '0.00001234');
  assert.strictEqual(spec.fmtNum('x'), '—');
  assert.strictEqual(spec.toNum('81,930.50'), 81930.5);
  assert.ok(Number.isNaN(spec.toNum('abc')));
  assert.strictEqual(spec.toNum(''), undefined);
});

test('placeholders in a message are filled in', () => {
  assert.strictEqual(
    spec.renderMessage('{{ticker}} at {{close}} ({{interval}}) {{ unknown }}', { symbol: 'XAUUSD', price: 2412.5, interval: '4h' }),
    'XAUUSD at 2,412.5 (4h) {{ unknown }}',
  );
});

test('old clients still see a direction and target for a simple price alert', () => {
  assert.deepStrictEqual(spec.compatFields([price('CROSSING_UP', 100)], 90), { direction: 'ABOVE', targetPrice: '100' });
  assert.deepStrictEqual(spec.compatFields([price('LESS_THAN', 80)], 90), { direction: 'BELOW', targetPrice: '80' });
  assert.deepStrictEqual(spec.compatFields([price('CROSSING', 80)], 90), { direction: 'BELOW', targetPrice: '80' });
  assert.deepStrictEqual(spec.compatFields([price('CROSSING', 95)], 90), { direction: 'ABOVE', targetPrice: '95' });
  assert.deepStrictEqual(spec.compatFields([{ left: { id: 'RSI', period: 14 }, operator: 'LESS_THAN', rightKind: 'VALUE', value: 30 }], 90), { direction: null, targetPrice: null });
});

test('an alert stored before conditions existed has a spec', () => {
  const s = spec.specOf({ direction: 'ABOVE', targetPrice: '2400', repeatable: true });
  assert.deepStrictEqual(s.conditions, [price('GREATER_THAN', 2400)]);
  assert.strictEqual(s.trigger, 'ONCE_PER_MINUTE');
  assert.strictEqual(s.channels.email, true);
  assert.deepStrictEqual(spec.specOf({}).conditions, []);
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
