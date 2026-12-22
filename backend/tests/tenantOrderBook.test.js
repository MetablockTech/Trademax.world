/**
 * Phase 5a — one order book per broker per symbol.
 *
 * Run:  node tests/tenantOrderBook.test.js   (local MongoDB, scratch DB)
 *
 * Internal matching pairs one client's resting order with another's. Across
 * brokers that would be a trade between two different brokers' books — the
 * money on each side sits with a different broker — and every broker's
 * clients would see the others' resting orders. The engine keys its books
 * (and their serialisation queues) by broker + symbol; the platform keeps
 * the bare symbol, so nothing changes for it. The book and trade tape go out
 * on the broker's own WS channel.
 */
const assert = require('assert');
const mongoose = require('mongoose');

const SCRATCH = 'mongodb://127.0.0.1:27017/tenant_book_scratch';

require('../src/models');
const Tenant = require('../src/models/Tenant');
const tenantService = require('../src/services/tenantService');
const engine = require('../src/matching-engine/MatchingEngine');
const ws = require('../src/websocket/server');

const results = [];
let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; results.push(`  ✓ ${name}`); }
  catch (err) { failed++; results.push(`  ✗ ${name}\n      ${err.message.split('\n')[0]}`); }
}

const oid = () => new mongoose.Types.ObjectId();
const order = (tenantId, side, price, extra = {}) => ({
  _id: oid(), tenantId, symbol: 'EURUSD', side, type: 'LIMIT', price, quantity: '1', filledQuantity: '0',
  accountId: oid(), userId: oid(), createdAt: new Date(), ...extra,
});

(async () => {
  try {
    await mongoose.connect(SCRATCH, { serverSelectionTimeoutMS: 2000 });
  } catch (e) {
    console.log(`\n  SKIPPED — no local MongoDB (${e.message.slice(0, 60)})\n`);
    process.exit(0);
  }
  assert.strictEqual(mongoose.connection.db.databaseName, 'tenant_book_scratch');
  await mongoose.connection.db.dropDatabase();
  tenantService.invalidate();
  const DEF = await tenantService.ensureDefaultTenant();
  const A = String((await Tenant.create({ code: 'ALPHA', name: 'Alpha' }))._id);
  const B = String((await Tenant.create({ code: 'BETA', name: 'Beta' }))._id);
  await engine._ensurePlatformTenant();

  await test("the platform's book keeps the bare symbol — with its own id or no tenant at all", async () => {
    assert.strictEqual(engine._bookKey(DEF.id, 'EURUSD'), 'EURUSD');
    assert.strictEqual(engine._bookKey(null, 'EURUSD'), 'EURUSD');
    assert.strictEqual(engine._bookKey(A, 'EURUSD'), `${A}:EURUSD`);
  });

  await test("a broker's resting order is on its own book only — not another broker's, not the platform's", async () => {
    await engine.addToBook(order(A, 'SELL', '1.10'));
    const asks = (t) => engine.getSnapshot('EURUSD', 5, t).asks.length;
    assert.strictEqual(asks(A), 1);
    assert.strictEqual(asks(B), 0);
    assert.strictEqual(asks(DEF.id), 0);
    assert.strictEqual(asks(null), 0);
  });

  await test("a crossing BUY at another broker finds nothing to fill against", async () => {
    const buyB = order(B, 'BUY', '1.20');
    const atB = engine.getBook(engine._bookKey(B, 'EURUSD'), 'EURUSD').match(buyB);
    assert.strictEqual(atB.fills.length, 0, "B's client did not trade with A's");
    // Control: the same BUY at A does cross A's ask.
    const atA = engine.getBook(engine._bookKey(A, 'EURUSD'), 'EURUSD').match(order(A, 'BUY', '1.20'));
    assert.strictEqual(atA.fills.length, 1);
  });

  await test('platform orders from before and after the backfill share one book', async () => {
    await engine.addToBook(order(null, 'BUY', '1.05'));
    await engine.addToBook(order(DEF.id, 'BUY', '1.04'));
    assert.strictEqual(engine.getSnapshot('EURUSD', 5).bids.length, 2);
  });

  await test("removing an order takes it off its own broker's book", async () => {
    const o = order(B, 'SELL', '1.30');
    await engine.addToBook(o);
    assert.strictEqual(engine.getSnapshot('EURUSD', 5, B).asks.length, 1);
    await engine.removeFromBook('EURUSD', String(o._id), 'SELL', B);
    assert.strictEqual(engine.getSnapshot('EURUSD', 5, B).asks.length, 0);
  });

  await test('serialisation: two brokers\' books queue apart; the platform and B-book keys are unchanged', async () => {
    assert.strictEqual(engine._queueKey({ symbol: 'EURUSD', tenantId: A, routing: 'INTERNAL_MATCHING' }), `sym:${A}:EURUSD`);
    assert.strictEqual(engine._queueKey({ symbol: 'EURUSD', tenantId: DEF.id, routing: 'INTERNAL' }), 'sym:EURUSD');
    const acct = oid();
    assert.strictEqual(engine._queueKey({ symbol: 'EURUSD', tenantId: A, routing: 'B_BOOK', accountId: acct }), `pos:${acct}:EURUSD`);
  });

  await test("WS: a broker's book reaches its own site's subscribers, under the plain channel name", async () => {
    const sock = (broker) => {
      const got = [];
      return {
        got, readyState: 1, subscriptions: new Set(), siteBroker: Promise.resolve(broker),
        send(m) { got.push(JSON.parse(m)); },
      };
    };
    const onA = sock(A);
    const onB = sock(B);
    const onPlatform = sock(null);
    for (const s of [onA, onB, onPlatform]) {
      // eslint-disable-next-line no-await-in-loop
      await ws._handleClientMessage(s, { action: 'subscribe', channel: 'orderbook:EURUSD' });
    }
    ws.broadcastOrderBook('EURUSD', { bids: [], asks: [{ price: '1.10' }] }, A);
    ws.broadcastOrderBook('EURUSD', { bids: [{ price: '1.05' }], asks: [] });
    ws._flush();
    const events = (s) => s.got.filter((m) => m.type === 'event');
    assert.deepStrictEqual(events(onA).map((m) => [m.channel, m.data.asks.length]), [['orderbook:EURUSD', 1]]);
    assert.strictEqual(events(onB).length, 0, "B's site never sees A's book");
    assert.deepStrictEqual(events(onPlatform).map((m) => m.data.bids.length), [1], 'the platform gets its own, as before');

    ws.broadcastTrade({ symbol: 'EURUSD', price: '1.10', quantity: '1', side: 'BUY', ts: 1 }, A);
    await ws._handleClientMessage(onB, { action: 'subscribe', channel: 'trades:EURUSD' });
    ws.broadcastTrade({ symbol: 'EURUSD', price: '1.11', quantity: '1', side: 'BUY', ts: 2 }, A);
    assert.ok(!onB.got.some((m) => m.type === 'event' && m.channel === 'trades:EURUSD'), "B's site does not hear A's tape");

    // The external feed's depth is everyone's: broker sites hear it too.
    for (const s of [onA, onB, onPlatform]) s.got.length = 0;
    ws.publishShared('orderbook:EURUSD', { bids: [{ price: '1.0999' }], asks: [{ price: '1.1001' }], source: 'external' });
    ws._flush();
    for (const [name, s] of [['A', onA], ['B', onB], ['platform', onPlatform]]) {
      const ev = s.got.filter((m) => m.type === 'event' && m.channel === 'orderbook:EURUSD');
      assert.strictEqual(ev.length, 1, `${name}'s site gets the shared depth once`);
      assert.strictEqual(ev[0].data.source, 'external');
    }
  });

  await mongoose.connection.db.dropDatabase();
  await mongoose.disconnect();
  console.log(results.join('\n'));
  console.log(`\n  ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch(async (e) => {
  console.error(e);
  try { await mongoose.disconnect(); } catch (_) { /* */ }
  process.exit(1);
});
