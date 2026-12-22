/**
 * Upstox feed — MCX futures get keys and a price.
 *
 * Run:  node tests/upstoxMcx.test.js
 *
 * No network, no database: the Instrument model, the key mapper, candles and
 * Upstox's LTP endpoint are fakes.
 *
 * The bug: MCX commodity futures sat at price 0 with an empty chart on a
 * server running INDIAN_FEED=upstox. Their Upstox keys are stamped by
 * upstoxFnoMap, which only ran 07:00–10:00 IST after a successful Dhan sync —
 * a restart after 10:00 or a failed sync meant no keys, and an MCX future has
 * no spot to fall back on. And the poll runs only in session, so a contract
 * that never ticked stayed at 0 all weekend.
 *
 * What must hold:
 *   • the feed maps keys itself: on start, again within the hour while a
 *     future is unmapped, and every six hours regardless — never twice at once;
 *   • out of session, instruments still at 0 get Upstox's last price —
 *     as themselves when mapped, from the spot when they are index futures —
 *     without a candle and without looking like a live tick.
 */
const assert = require('assert');
const path = require('path');

const SRC = path.join(__dirname, '..', 'src');
const fake = (rel, exportsObj) => {
  const file = require.resolve(path.join(SRC, rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports: exportsObj };
};

const state = { unmapped: 0, unpriced: [], equities: [], bulk: [], maps: 0, candles: 0, ltpKeys: [] };
const q = (rows) => ({ select() { return this; }, lean: async () => rows });
fake('models/Instrument.js', {
  countDocuments: async () => state.unmapped,
  find: (filter) => q(filter.segment === 'EQ' ? state.equities : state.unpriced),
  bulkWrite: async (ops) => { state.bulk.push(...ops); },
});
let mapResolve = null;
fake('services/upstoxFnoMap.js', {
  mapFnoKeys: () => { state.maps += 1; return new Promise((r) => { mapResolve = () => r({ matched: 13, fno: 13, updated: 13 }); setTimeout(mapResolve, 5); }); },
});
fake('services/candleService.js', { updateCandlesForTrade: async () => { state.candles += 1; } });

const LTP = {
  'MCX_FO|569900': 5512,          // CRUDEOILOCT26FUT
  'NSE_INDEX|Nifty 50': 23146.15, // spot for NIFTYOCT26FUT
  'MCX_FO|000000': 0,             // a contract Upstox has no price for
};
global.fetch = async (url) => {
  const keys = decodeURIComponent(String(url).split('instrument_key=')[1] || '').split(',');
  state.ltpKeys.push(...keys);
  const data = {};
  for (const k of keys) if (k in LTP) data[k.replace('|', ':')] = { instrument_token: k, last_price: LTP[k] };
  return { ok: true, status: 200, json: async () => ({ status: 'success', data }) };
};
process.env.UPSTOX_ACCESS_TOKEN = 'test-token';

const feed = require('../src/services/upstoxFeed');

let passed = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const reset = () => {
  feed._reset();
  Object.assign(state, { unmapped: 0, unpriced: [], equities: [], bulk: [], maps: 0, candles: 0, ltpKeys: [] });
};
const H = 60 * 60 * 1000;

console.log('upstox MCX');

test('on start the keys are mapped once, even when asked twice at once', async () => {
  reset();
  const a = feed._ensureMapped({ force: true, now: 1000 });
  const b = feed._ensureMapped({ force: true, now: 1001 });
  await Promise.all([a, b]);
  assert.strictEqual(state.maps, 1);
});

test('within the hour: not again; after an hour: only while a future is unmapped; after six: always', async () => {
  reset();
  await feed._ensureMapped({ force: true, now: 0 });
  state.unmapped = 5;
  await feed._ensureMapped({ now: 30 * 60 * 1000 });
  assert.strictEqual(state.maps, 1, 'too soon');
  state.unmapped = 0;
  await feed._ensureMapped({ now: 2 * H });
  assert.strictEqual(state.maps, 1, 'nothing unmapped');
  state.unmapped = 3;
  await feed._ensureMapped({ now: 2 * H + 1 });
  assert.strictEqual(state.maps, 2, 'an unmapped future after an hour');
  state.unmapped = 0;
  await feed._ensureMapped({ now: 2 * H + 1 + 6 * H });
  assert.strictEqual(state.maps, 3, 'six hours on, regardless');
});

test('off-hours: unpriced contracts get the last price, as themselves or from the spot', async () => {
  reset();
  state.unpriced = [
    { _id: 'c1', symbol: 'CRUDEOILOCT26FUT', exchange: 'MCX', segment: 'FUT', underlying: 'CRUDEOIL', upstoxKey: 'MCX_FO|569900', pricePrecision: 0 },
    { _id: 'n1', symbol: 'NIFTYOCT26FUT', exchange: 'NFO', segment: 'FUT', underlying: 'NIFTY', pricePrecision: 2 },
    { _id: 'g1', symbol: 'GOLDDEC26FUT', exchange: 'MCX', segment: 'FUT', underlying: 'GOLD', pricePrecision: 0 }, // no key, no spot
    { _id: 'z1', symbol: 'ZINCOCT26FUT', exchange: 'MCX', segment: 'FUT', underlying: 'ZINC', upstoxKey: 'MCX_FO|000000', pricePrecision: 2 },
  ];
  const n = await feed._seedUnpriced({ now: Date.UTC(2026, 9, 17, 6, 0, 0) });
  assert.strictEqual(n, 2);
  const byId = Object.fromEntries(state.bulk.map((op) => [op.updateOne.filter._id, op.updateOne.update.$set]));
  assert.deepStrictEqual(Object.keys(byId).sort(), ['c1', 'n1']);
  assert.strictEqual(byId.c1.lastPrice, '5512.00'); // same rounding as the live poll (pricePrecision || 2)
  assert.strictEqual(byId.n1.lastPrice, '23146.15');
  assert.ok(byId.c1.lastPriceUpdatedAt instanceof Date);
  for (const set of Object.values(byId)) {
    assert.ok(!('feedUpdatedAt' in set) && !('lastChangeAt' in set), 'not a live tick');
  }
  assert.strictEqual(state.candles, 0, 'no candle while the session is shut');
  assert.ok(!state.ltpKeys.includes(undefined));
});

test('nothing unpriced: nothing asked of Upstox', async () => {
  reset();
  assert.strictEqual(await feed._seedUnpriced(), 0);
  assert.strictEqual(state.ltpKeys.length, 0);
});

(async () => {
  for (const [name, fn] of tests) {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  }
  console.log(`\n${passed} passed`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
