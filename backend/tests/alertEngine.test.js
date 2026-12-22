/**
 * Alerts — the engine: loading, claiming, delivering.
 *
 * Run:  node tests/alertEngine.test.js
 *
 * No network, no database: the models, candles, notifications, push, email
 * and the WebSocket broadcaster are replaced with in-memory fakes before
 * services/alertEngine is loaded.
 *
 * What must hold:
 *   • a one-shot alert that fires is switched off in the same write that
 *     claims it, and is delivered exactly on the channels it asked for;
 *   • an alert paused between "evaluate" and "claim" is not delivered;
 *   • an expired alert is switched off and its screens are told;
 *   • candles are read once per symbol and interval per tick, however many
 *     alerts share them.
 */
const assert = require('assert');
const path = require('path');

const SRC = path.join(__dirname, '..', 'src');
const fake = (rel, exportsObj) => {
  const file = require.resolve(path.join(SRC, rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports: exportsObj };
};

/* ------------------------------- fakes -------------------------------- */

const db = { alerts: [], instruments: [] };
const calls = { notify: [], push: [], email: [], ws: [], candles: [] };

const matches = (doc, filter) => Object.entries(filter).every(([k, v]) => {
  if (k === '_id' && v && v.$in) return v.$in.map(String).includes(String(doc._id));
  if (v && typeof v === 'object' && ('$ne' in v || '$lte' in v)) {
    const x = doc[k];
    if ('$ne' in v && x === v.$ne) return false;
    if ('$lte' in v && !(x != null && new Date(x) <= v.$lte)) return false;
    return true;
  }
  return String(doc[k]) === String(v);
});

const query = (result) => {
  const q = {
    select: () => q, limit: () => q, lean: () => q, sort: () => q, setOptions: () => q,
    then: (res, rej) => Promise.resolve(typeof result === 'function' ? result() : result).then(res, rej),
  };
  return q;
};

fake('models/PriceAlert.js', {
  find: (filter) => query(() => db.alerts.filter((a) => matches(a, filter)).map((a) => ({ ...a }))),
  updateMany: async (filter, update) => {
    for (const a of db.alerts) if (matches(a, filter)) Object.assign(a, update.$set);
    return {};
  },
  findOneAndUpdate: (filter, update) => query(() => {
    const a = db.alerts.find((x) => matches(x, filter));
    if (!a) return null;
    Object.assign(a, update.$set);
    for (const [k, v] of Object.entries(update.$inc || {})) a[k] = (a[k] || 0) + v;
    return { ...a };
  }),
});
fake('models/Instrument.js', {
  find: () => query(() => db.instruments.map((i) => ({ ...i }))),
});
fake('models/User.js', {
  findById: () => query({ email: 'trader@example.com', tenantId: null }),
});
fake('websocket/server.js', { notifyUser: (userId, channel, data) => calls.ws.push({ userId, channel, data }) });
fake('services/candleService.js', {
  getCandles: async (symbol, timeframe, limit) => {
    calls.candles.push(`${symbol}|${timeframe}|${limit}`);
    const now = Date.now();
    const tf = { '1m': 60000, '1h': 3600000 }[timeframe];
    // Descending, as the real service returns: steadily rising closes → RSI 100.
    return Array.from({ length: limit }, (_, i) => {
      const c = String(100 + (limit - i));
      return { openTime: new Date(Math.floor(now / tf) * tf - (i + 1) * tf), open: c, high: c, low: c, close: c, volume: '1' };
    });
  },
});
fake('services/notificationService.js', { sendToUser: async (userId, payload) => { calls.notify.push({ userId, payload }); } });
fake('services/pushService.js', { sendToUser: async (payload) => { calls.push.push(payload); } });
fake('services/emailService.js', { sendAlertTriggered: async (payload) => { calls.email.push(payload); } });

const engine = require('../src/services/alertEngine');

/* ------------------------------- tests -------------------------------- */

let passed = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const reset = () => {
  db.alerts = [];
  db.instruments = [];
  for (const k of Object.keys(calls)) calls[k] = [];
  engine._memState.clear();
};
const priceAlert = (over = {}) => ({
  _id: over._id || `a${Math.random().toString(36).slice(2, 8)}`,
  userId: 'u1',
  symbol: 'BTCUSD',
  isActive: true,
  createdAt: new Date(Date.now() - 60000),
  armedAt: new Date(Date.now() - 60000),
  conditions: [{ left: { id: 'PRICE' }, operator: 'CROSSING', rightKind: 'VALUE', value: 100 }],
  interval: '1m',
  trigger: 'ONCE',
  channels: { app: true, toast: true, email: false },
  expiresAt: null,
  message: null,
  ...over,
});
const setPrice = (p) => { db.instruments = [{ symbol: 'BTCUSD', lastPrice: String(p) }]; };

console.log('alertEngine');

test('a one-shot crossing fires once, switches off, and is delivered on its channels', async () => {
  reset();
  const a = priceAlert({ _id: 'x1' });
  db.alerts.push(a);
  setPrice(105);
  let r = await engine.runAlerts();
  assert.deepStrictEqual(r, { evaluated: 1, fired: 0 }, 'first look learns');
  setPrice(99);
  r = await engine.runAlerts();
  assert.deepStrictEqual(r, { evaluated: 1, fired: 1 });
  assert.strictEqual(a.isActive, false);
  assert.strictEqual(a.triggerCount, 1);
  assert.strictEqual(a.triggeredPrice, '99');

  const ws = calls.ws.filter((c) => c.channel === 'alerts');
  assert.strictEqual(ws.length, 1);
  assert.deepStrictEqual(
    { event: ws[0].data.event, title: ws[0].data.title, toast: ws[0].data.toast, link: ws[0].data.link },
    { event: 'triggered', title: 'BTCUSD Crossing 100', toast: true, link: '/trade?symbol=BTCUSD' },
  );
  assert.strictEqual(calls.notify.length, 1);
  assert.strictEqual(calls.notify[0].payload.type, 'PRICE_ALERT');
  assert.strictEqual(calls.notify[0].payload.message, 'Price 99');
  assert.strictEqual(calls.push.length, 1);
  assert.strictEqual(calls.email.length, 0, 'email was not asked for');

  r = await engine.runAlerts();
  assert.deepStrictEqual(r, { evaluated: 0, fired: 0 }, 'it is off now');
});

test('the user message and email channel are honoured; toast can be off', async () => {
  reset();
  db.alerts.push(priceAlert({
    conditions: [{ left: { id: 'PRICE' }, operator: 'GREATER_THAN', rightKind: 'VALUE', value: 100 }],
    message: '{{ticker}} broke out at {{close}}',
    channels: { app: false, toast: false, email: true },
  }));
  setPrice(101.5);
  await engine.runAlerts();
  assert.strictEqual(calls.notify.length, 0);
  assert.strictEqual(calls.push.length, 0);
  assert.strictEqual(calls.email.length, 1);
  assert.strictEqual(calls.email[0].title, 'BTCUSD broke out at 101.5');
  assert.strictEqual(calls.ws.find((c) => c.channel === 'alerts').data.toast, false);
});

test('an alert paused between evaluating and claiming is not delivered', async () => {
  reset();
  const a = priceAlert({ conditions: [{ left: { id: 'PRICE' }, operator: 'GREATER_THAN', rightKind: 'VALUE', value: 100 }] });
  db.alerts.push(a);
  setPrice(101);
  // The fake's find returns copies, so flipping the stored row after the
  // read is exactly a pause landing mid-tick.
  const realFind = require.cache[require.resolve(path.join(SRC, 'models/PriceAlert.js'))].exports.find;
  require.cache[require.resolve(path.join(SRC, 'models/PriceAlert.js'))].exports.find = (filter) => {
    const q = realFind(filter);
    const then = q.then;
    q.then = (res, rej) => then((rows) => { a.isActive = false; return rows; }).then(res, rej);
    return q;
  };
  try {
    const r = await engine.runAlerts();
    assert.strictEqual(r.fired, 0);
    assert.strictEqual(calls.notify.length + calls.push.length + calls.email.length, 0);
  } finally {
    require.cache[require.resolve(path.join(SRC, 'models/PriceAlert.js'))].exports.find = realFind;
  }
});

test('an expired alert is switched off and its screens are told', async () => {
  reset();
  const a = priceAlert({ expiresAt: new Date(Date.now() - 1000) });
  db.alerts.push(a);
  setPrice(105);
  await engine.runAlerts();
  assert.strictEqual(a.isActive, false);
  assert.ok(a.expiredAt instanceof Date);
  assert.ok(calls.ws.some((c) => c.channel === 'alerts' && c.data.event === 'expired' && c.data.alertId === String(a._id)));
});

test('candles are read once per symbol and interval, and price-only alerts read none', async () => {
  reset();
  const rsi = { left: { id: 'RSI', period: 14 }, operator: 'GREATER_THAN', rightKind: 'VALUE', value: 70 };
  db.alerts.push(priceAlert({ conditions: [rsi], trigger: 'ONCE_PER_BAR' }));
  db.alerts.push(priceAlert({ conditions: [rsi], trigger: 'ONCE_PER_BAR' }));
  db.alerts.push(priceAlert({ conditions: [rsi], interval: '1h', trigger: 'ONCE_PER_BAR' }));
  db.alerts.push(priceAlert());
  setPrice(500);
  const r = await engine.runAlerts();
  assert.strictEqual(calls.candles.length, 2, calls.candles.join(', '));
  assert.ok(calls.candles.includes('BTCUSD|1m|58'));
  assert.ok(calls.candles.includes('BTCUSD|1h|58'));
  assert.strictEqual(r.fired, 3, 'RSI of a steady rise is 100, above 70');
});

(async () => {
  for (const [name, fn] of tests) {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  }
  console.log(`\n${passed} passed`);
})().catch((e) => { console.error(e); process.exit(1); });
