/**
 * Trading Rules enforcement on the real order paths — against a real (local,
 * scratch) MongoDB.
 *
 * Run:  node tests/tradingRulesEnforcement.test.js
 *
 * Uses mongodb://127.0.0.1:27017/trading_rules_enforcement_scratch_test —
 * hardcoded, never MONGODB_URI — and drops it before and after. Skips
 * (exit 0) when no local Mongo answers.
 *
 * The matching engine is stubbed (records the order, marks it FILLED): what is
 * under test is what reaches it and what is refused before it.
 *
 * What must hold:
 *   • placement: a LIMIT or MARKET order on a symbol the Manager disabled is
 *     refused (TRADING_DISABLED_FOR_INSTRUMENT) and no order is written;
 *   • placement: with an open SELL, a BUY on the same symbol and account is
 *     refused (HEDGING_NOT_PERMITTED) — the rule is on with nothing saved; a
 *     same-side order passes; with blockHedging 0 the opposite order passes;
 *   • trigger: a pending order whose symbol was disabled after placement is
 *     REJECTED with the reason when it triggers, its locked margin goes back
 *     to the wallet, the client gets a bell entry, and the engine never sees
 *     it (it used to fall back to the engine); the same for a pending order
 *     that would hedge an open position;
 *   • a close (closeOnly) still reaches the engine on a disabled symbol, a
 *     non-refusal routing failure still takes the B-book fallback, and with
 *     the rule off a triggered opposite order reaches the engine;
 *   • SL / TP: a BUY position is judged at the bid, a SELL at the ask (not
 *     the mid), and the closing order is pinned so it fills at that price.
 */
process.env.NODE_ENV = 'test';
process.env.BROKER_ENCRYPTION_KEY = process.env.BROKER_ENCRYPTION_KEY || 'a'.repeat(64);
process.env.BROKER_SYNC_ENABLED = 'false';

const assert = require('assert');
const mongoose = require('mongoose');

const SCRATCH = 'mongodb://127.0.0.1:27017/trading_rules_enforcement_scratch_test';

const User = require('../src/models/User');
const TradingAccount = require('../src/models/TradingAccount');
const Instrument = require('../src/models/Instrument');
const Position = require('../src/models/Position');
const Order = require('../src/models/Order');
const { Wallet } = require('../src/models/Wallet');
const { Notification } = require('../src/models/index');
const walletService = require('../src/services/walletService');
const tradingRules = require('../src/services/tradingRules.service');
const orderRouter = require('../src/services/orderRouter.service');
const { D } = require('../src/utils/decimal');
const { sideQuotes, closingQuote } = require('../src/utils/quotes');

// ── Stubbed engine ──
const engine = require('../src/matching-engine/MatchingEngine');
const engineCalls = [];
engine.submit = async (order) => {
  engineCalls.push(order);
  order.status = 'FILLED';
  await order.save();
  return order;
};

const worker = require('../src/services/backgroundWorker');
const { placeOrder } = require('../src/controllers/orderController');

const place = async (user, body) => {
  const res = {
    statusCode: null, body: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
  let err = null;
  await placeOrder({ userId: user._id, user, body, headers: {}, ip: '127.0.0.1' }, res, (e) => { err = e; });
  return { err, res };
};

(async () => {
  try {
    await mongoose.connect(SCRATCH, { serverSelectionTimeoutMS: 2000 });
  } catch (e) {
    console.log('SKIP — no local MongoDB on 27017:', e.message);
    process.exit(0);
  }
  await mongoose.connection.dropDatabase();

  let passed = 0;
  const step = (name) => { passed += 1; console.log(`✓ ${name}`); };
  const fresh = () => new Date();

  try {
    const user = await User.create({ email: 'client@x.test', passwordHash: 'x', firstName: 'Ravi' });
    const userDoc = await User.findById(user._id);
    const acc = await TradingAccount.create({ userId: user._id, accountNumber: 'TA0001', baseCurrency: 'USD' });
    await walletService.credit({ userId: user._id, accountId: acc._id, currency: 'USD', amount: '100000', type: 'DEPOSIT', note: 'seed' });
    const locked = async () => (await Wallet.findOne({ userId: user._id, accountId: acc._id, currency: 'USD' }).lean()).locked;

    const mkInst = (over) => Instrument.create({
      name: over.symbol, baseCurrency: 'X', quoteCurrency: 'USD', category: 'CRYPTO',
      lastPrice: '100', lastPriceUpdatedAt: fresh(), ...over,
    });
    const btc = await mkInst({ symbol: 'BTCUSD', baseCurrency: 'BTC', lastPrice: '60000', tradingEnabled: false });
    const eth = await mkInst({ symbol: 'ETHUSD', baseCurrency: 'ETH', lastPrice: '3000', spreadValue: '1', spreadType: 'FIXED' });
    const eur = await mkInst({ symbol: 'EURUSD', baseCurrency: 'EUR', category: 'FOREX', lastPrice: '1.1', spreadValue: '0.0004', spreadType: 'FIXED' });

    const mkPos = (inst, over) => Position.create({
      userId: user._id, accountId: acc._id, instrumentId: inst._id, symbol: inst.symbol,
      side: 'BUY', positionSide: (over && over.side === 'SELL') ? 'SHORT' : 'LONG',
      quantity: '1', entryPrice: String(inst.lastPrice), status: 'OPEN', openedAt: new Date(), ...over,
    });
    const mkPending = async (inst, over, margin) => {
      const o = await Order.create({
        userId: user._id, accountId: acc._id, instrumentId: inst._id, symbol: inst.symbol,
        side: 'BUY', positionSide: 'LONG', type: 'LIMIT', quantity: '1', status: 'PENDING',
        lockedMargin: margin || '0', ...over,
      });
      if (margin) {
        await walletService.lockMargin({ userId: user._id, accountId: acc._id, currency: 'USD', amount: margin, orderId: o._id, note: 'test lock' });
      }
      return o;
    };

    // ── 1. Placement on a disabled symbol ──
    assert.strictEqual(await tradingRules.hasSavedRules(), false, 'nothing saved: the spec defaults apply');
    for (const body of [
      { accountId: String(acc._id), symbol: 'BTCUSD', side: 'BUY', quantity: '0.01', orderMode: 'LIMIT', price: '59000' },
      { accountId: String(acc._id), symbol: 'BTCUSD', side: 'SELL', quantity: '0.01', orderMode: 'LIMIT', price: '61000' },
      { accountId: String(acc._id), symbol: 'BTCUSD', side: 'BUY', quantity: '0.01', orderMode: 'MARKET' },
    ]) {
      const { err } = await place(userDoc, body);
      assert.ok(err, `expected a refusal for ${body.side} ${body.orderMode}`);
      assert.strictEqual(err.code, 'TRADING_DISABLED_FOR_INSTRUMENT', `${err.code}: ${err.message}`);
    }
    assert.strictEqual(await Order.countDocuments({ symbol: 'BTCUSD' }), 0, 'no order written');
    assert.strictEqual(engineCalls.length, 0);
    step('placement: LIMIT and MARKET on a disabled symbol refused, nothing written');

    // ── 2. Hedging at placement ──
    const ethShort = await mkPos(eth, { side: 'SELL', quantity: '1' });
    for (const body of [
      { accountId: String(acc._id), symbol: 'ETHUSD', side: 'BUY', quantity: '0.1', orderMode: 'LIMIT', price: '2900' },
      { accountId: String(acc._id), symbol: 'ETHUSD', side: 'BUY', quantity: '0.1', orderMode: 'MARKET' },
      // Request flags are not stored on the order, so they do not make it a close.
      { accountId: String(acc._id), symbol: 'ETHUSD', side: 'BUY', quantity: '0.1', orderMode: 'MARKET', reduceOnly: true },
    ]) {
      const { err } = await place(userDoc, body);
      assert.ok(err, 'expected a hedging refusal');
      assert.strictEqual(err.code, 'HEDGING_NOT_PERMITTED', `${err.code}: ${err.message}`);
      assert.ok(/close that position/.test(err.message), err.message);
    }
    assert.strictEqual(await Order.countDocuments({ symbol: 'ETHUSD' }), 0);
    {
      const { err, res } = await place(userDoc, { accountId: String(acc._id), symbol: 'ETHUSD', side: 'SELL', quantity: '0.1', orderMode: 'LIMIT', price: '3100' });
      assert.ifError(err);
      assert.strictEqual(res.statusCode, 201, 'adding to the SELL is not hedging');
    }
    await tradingRules.setRules({ blockHedging: 0 }, null);
    {
      const { err, res } = await place(userDoc, { accountId: String(acc._id), symbol: 'ETHUSD', side: 'BUY', quantity: '0.1', orderMode: 'LIMIT', price: '2900' });
      assert.ifError(err);
      assert.strictEqual(res.statusCode, 201, 'rule off: the opposite order is accepted');
    }
    await Order.deleteMany({ symbol: 'ETHUSD' });
    await tradingRules.setRules({}, null); // back to the defaults (blockHedging 1)
    assert.strictEqual((await tradingRules.getRules()).blockHedging, 1);
    step('placement: opposite order refused as hedging; same side passes; rule off passes');

    // ── 3. Trigger: symbol disabled after placement ──
    const lockedBefore = await locked();
    const btcLimit = await mkPending(btc, { price: '60500' }, '100');
    assert.ok(Math.abs(Number(await locked()) - Number(lockedBefore) - 100) < 1e-6, 'margin locked');
    await worker._triggerLimitOrders();
    let o = await Order.findById(btcLimit._id).lean();
    assert.strictEqual(o.status, 'REJECTED');
    assert.ok(/Trading is disabled for BTCUSD/.test(o.rejectionReason), o.rejectionReason);
    assert.strictEqual(o.marginReleased, true);
    assert.ok(Math.abs(Number(await locked()) - Number(lockedBefore)) < 1e-6, 'locked margin returned'); // the wallet adds in doubles
    assert.strictEqual(engineCalls.length, 0, 'the engine never saw it');
    const note = await Notification.findOne({ userId: user._id, title: 'BTCUSD order not executed' }).lean();
    assert.ok(note && /Trading is disabled/.test(note.message), note && note.message);
    await worker._triggerLimitOrders(); // a second tick finds nothing to do
    assert.strictEqual(engineCalls.length, 0);
    step('trigger: disabled symbol → REJECTED with reason, margin released, client told, no engine fallback');

    // ── 4. Trigger: hedging ──
    const ethStop = await mkPending(eth, { type: 'STOP', stopPrice: '2990', price: null }, '50');
    await worker._triggerStopOrders();
    o = await Order.findById(ethStop._id).lean();
    assert.strictEqual(o.status, 'REJECTED');
    assert.ok(/Hedging is not permitted/.test(o.rejectionReason), o.rejectionReason);
    assert.strictEqual(o.marginReleased, true);
    assert.ok(Math.abs(Number(await locked()) - Number(lockedBefore)) < 1e-6, 'locked margin returned');
    assert.strictEqual(engineCalls.length, 0);
    step('trigger: a pending order that would hedge is REJECTED with the reason');

    // ── 5. What still gets through ──
    const btcLong = await mkPos(btc, { side: 'BUY' });
    const close = await Order.create({
      userId: user._id, accountId: acc._id, instrumentId: btc._id, symbol: 'BTCUSD', side: 'SELL', positionSide: 'LONG',
      type: 'MARKET', quantity: '1', status: 'PENDING', closeOnly: true, reduceOnly: true,
    });
    await worker._submit(close);
    assert.strictEqual(engineCalls.length, 1);
    assert.strictEqual(String(engineCalls[0]._id), String(close._id), 'the close reached the engine');
    assert.ok(btcLong);

    // A routing failure that is not a refusal keeps the B-book fallback.
    const realRoute = orderRouter.routeOrder;
    orderRouter.routeOrder = async () => { throw new Error('LP socket hang up'); };
    try {
      const odd = await mkPending(eur, { type: 'MARKET', side: 'SELL', positionSide: 'SHORT' });
      await worker._submit(odd);
      assert.strictEqual(String(engineCalls[engineCalls.length - 1]._id), String(odd._id), 'B-book fallback kept');
    } finally {
      orderRouter.routeOrder = realRoute;
    }

    await tradingRules.setRules({ blockHedging: 0 }, null);
    const ethLimit = await mkPending(eth, { price: '3001' });
    await worker._triggerLimitOrders();
    assert.strictEqual(String(engineCalls[engineCalls.length - 1]._id), String(ethLimit._id), 'rule off: the opposite order reaches the engine');
    await tradingRules.setRules({}, null);
    assert.ok(ethShort);
    step('a close on a disabled symbol, a non-refusal routing failure, and the rule off all reach the engine');

    // ── 6. SL / TP at bid / ask ──
    engineCalls.length = 0;
    await Position.updateMany({ status: 'OPEN' }, { $set: { status: 'CLOSED' } });
    assert.strictEqual(closingQuote(eur, 'BUY'), '1.0998');
    assert.strictEqual(closingQuote(eur, 'SELL'), '1.1002');
    const buySl = await mkPos(eur, { side: 'BUY', stopLoss: '1.0999' });   // bid 1.0998 ≤ 1.0999 (mid 1.1 would not)
    const sellSl = await mkPos(eur, { side: 'SELL', stopLoss: '1.1001' }); // ask 1.1002 ≥ 1.1001 (mid would not)
    const buyTp = await mkPos(eur, { side: 'BUY', takeProfit: '1.1' });    // bid 1.0998 < 1.1 (mid would fire)
    const sellTp = await mkPos(eur, { side: 'SELL', takeProfit: '1.1' });  // ask 1.1002 > 1.1 (mid would fire)
    await worker._checkSlTp();
    const st = async (p) => (await Position.findById(p._id).lean());
    assert.strictEqual((await st(buySl)).status, 'CLOSING');
    assert.strictEqual((await st(buySl)).closeReason, 'STOP_LOSS');
    assert.strictEqual((await st(sellSl)).status, 'CLOSING');
    assert.strictEqual((await st(sellSl)).closeReason, 'STOP_LOSS');
    assert.strictEqual((await st(buyTp)).status, 'OPEN', 'BUY TP is judged at the bid');
    assert.strictEqual((await st(sellTp)).status, 'OPEN', 'SELL TP is judged at the ask');
    assert.strictEqual(engineCalls.length, 2);
    const q = sideQuotes(eur);
    const half = D(eur.spreadValue).times('0.5');
    for (const c of engineCalls) {
      assert.ok(c.closeOnly && c.reduceOnly);
      assert.strictEqual(c.forcedFillPrice, '1.1');
      const fill = c.side === 'BUY' ? D(c.forcedFillPrice).plus(half) : D(c.forcedFillPrice).minus(half);
      assert.strictEqual(fill.toString(), c.side === 'SELL' ? q.bid : q.ask, 'the fill is the price the level was judged at');
    }
    step('SL / TP: BUY judged at the bid, SELL at the ask; the close fills there');
  } catch (e) {
    console.error('✗', e && e.stack ? e.stack : e);
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
    process.exit(1);
  }

  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  console.log(`\n${passed}/${passed} passed`);
  process.exit(0);
})();
