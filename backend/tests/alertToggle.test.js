/**
 * Alerts — pause / resume says what it wants.
 *
 * Run:  node tests/alertToggle.test.js
 *
 * No database: the PriceAlert model and the engine are in-memory fakes.
 *
 * The bug this guards: the web's alert list went stale (its socket had joined
 * with an expired token), so a one-shot alert that had already fired still
 * showed "Active · Pause". Pressing Pause FLIPPED it — i.e. re-armed it — and
 * it fired a second time. Now the client sends { active } and the server
 * sets exactly that; a request that is already true is a no-op.
 */
const assert = require('assert');
const path = require('path');

const SRC = path.join(__dirname, '..', 'src');
const fake = (rel, exportsObj) => {
  const file = require.resolve(path.join(SRC, rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports: exportsObj };
};

let row;
const forgotten = [];
const doc = () => ({
  ...row,
  save: async function save() { Object.assign(row, this); return this; },
  toObject() { const { save, toObject, ...rest } = this; return rest; },
});
fake('models/PriceAlert.js', {
  findOne: async () => (row ? doc() : null),
  countDocuments: async () => 0,
});
fake('models/Instrument.js', { findOne: () => ({ select: () => ({ lean: async () => null }) }) });
fake('services/alertEngine.js', { forget: (id) => forgotten.push(String(id)) });

const controller = require('../src/controllers/priceAlertController');

const call = (body) => new Promise((resolve, reject) => {
  const res = {
    status() { return this; },
    json: (payload) => resolve(payload.data),
  };
  controller.toggle({ params: { id: 'a1' }, userId: 'u1', body }, res, (err) => (err ? reject(err) : resolve(null)));
});

const fired = () => ({
  _id: 'a1',
  userId: 'u1',
  symbol: 'BTCUSD',
  isActive: false,
  trigger: 'ONCE',
  triggeredAt: new Date('2026-10-17T04:00:00Z'),
  triggeredPrice: '81560.6',
  triggerCount: 1,
  lastFiredBarTime: 1,
  expiresAt: new Date(Date.now() + 86400000),
  conditions: [{ left: { id: 'PRICE' }, operator: 'CROSSING', rightKind: 'VALUE', value: 81560.5 }],
});

let passed = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

console.log('alert toggle');

test('"Pause" on a fired one-shot leaves it off — it is not re-armed', async () => {
  row = fired();
  const out = await call({ active: false });
  assert.strictEqual(row.isActive, false);
  assert.ok(row.triggeredAt, 'still shows when it fired');
  assert.strictEqual(out.status, 'TRIGGERED');
});

test('"Resume" re-arms it: active, fired state cleared, armed now', async () => {
  row = fired();
  const before = Date.now();
  const out = await call({ active: true });
  assert.strictEqual(row.isActive, true);
  assert.strictEqual(row.triggeredAt, null);
  assert.strictEqual(row.lastFiredBarTime, null);
  assert.ok(row.armedAt.getTime() >= before);
  assert.strictEqual(out.status, 'ACTIVE');
  assert.ok(forgotten.includes('a1'), 'the engine forgets its old state');
});

test('"Pause" on an active alert pauses it; asking again changes nothing', async () => {
  row = { ...fired(), isActive: true, triggeredAt: null };
  await call({ active: false });
  assert.strictEqual(row.isActive, false);
  const out = await call({ active: false });
  assert.strictEqual(row.isActive, false);
  assert.strictEqual(out.status, 'PAUSED');
});

test('resuming an expired alert gives it a fresh month', async () => {
  row = { ...fired(), expiresAt: new Date(Date.now() - 1000), expiredAt: new Date() };
  await call({ active: true });
  assert.strictEqual(row.isActive, true);
  assert.strictEqual(row.expiredAt, null);
  assert.ok(row.expiresAt.getTime() > Date.now() + 29 * 86400000);
});

test('no body: the old flip, for apps that do not send one', async () => {
  row = { ...fired(), isActive: true, triggeredAt: null };
  await call(undefined);
  assert.strictEqual(row.isActive, false);
  await call({});
  assert.strictEqual(row.isActive, true);
});

(async () => {
  for (const [name, fn] of tests) {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  }
  console.log(`\n${passed} passed`);
})().catch((e) => { console.error(e); process.exit(1); });
