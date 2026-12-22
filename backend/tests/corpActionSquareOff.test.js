/**
 * Square-off before a corporate action's ex-date, and the max-holding sweep
 * that now shares its helpers — against a real (local, scratch) MongoDB.
 *
 * Run:  node tests/corpActionSquareOff.test.js
 *
 * Uses mongodb://127.0.0.1:27017/corp_squareoff_scratch_test — hardcoded,
 * never MONGODB_URI — and drops it before and after. Skips (exit 0) when no
 * local Mongo answers.
 *
 * Execution is stubbed: orderRouter.routeOrder "fills" the closing order by
 * closing the CLOSING position, routeCancel records the cancel. What is under
 * test is which positions and orders the sweep picks and what it writes.
 *
 * What must hold:
 *   • with the rule turned off nothing happens, even inside the window (the
 *     rule is on by default, so the test saves it off first);
 *   • inside [squareOffAt, exDate) with the rule on: the symbol's open
 *     positions close with reason CORPORATE_ACTION, its resting opening orders
 *     are cancelled, reduce-only orders and other symbols are left alone, the
 *     client gets a bell notification, and the action records the count;
 *   • before the window, from the ex-date, and once applied: nothing;
 *   • a second sweep finds nothing more;
 *   • max holding still squares off a position held past its limit.
 */
process.env.NODE_ENV = 'test';

const assert = require('assert');
const mongoose = require('mongoose');

const SCRATCH = 'mongodb://127.0.0.1:27017/corp_squareoff_scratch_test';

const User = require('../src/models/User');
const TradingAccount = require('../src/models/TradingAccount');
const Position = require('../src/models/Position');
const Order = require('../src/models/Order');
const CorporateAction = require('../src/models/CorporateAction');
const { Notification } = require('../src/models/index');
const tradingRules = require('../src/services/tradingRules.service');
const orderRouter = require('../src/services/orderRouter.service');

// ── Stubbed execution ──
const submitted = [];
orderRouter.routeOrder = async ({ order }) => {
  submitted.push(order);
  await Position.updateOne(
    { accountId: order.accountId, symbol: order.symbol, status: 'CLOSING' },
    { $set: { status: 'CLOSED', closedAt: new Date(), settled: true } }
  );
  order.status = 'FILLED';
  await order.save();
  return { settledOrder: order };
};
const routedCancels = [];
orderRouter.routeCancel = async ({ order }) => {
  routedCancels.push(String(order._id));
  order.status = 'CANCELLED';
  await order.save();
  return order;
};

const worker = require('../src/services/backgroundWorker');

(async () => {
  try {
    await mongoose.connect(SCRATCH, { serverSelectionTimeoutMS: 2000 });
  } catch (e) {
    console.log('SKIP — no local MongoDB on 27017:', e.message);
    process.exit(0);
  }
  await mongoose.connection.dropDatabase();

  const user = await User.create({ email: 'client@x.test', passwordHash: 'x', firstName: 'Ravi' });
  const acc = await TradingAccount.create({ userId: user._id, accountNumber: 'TA0001', baseCurrency: 'INR' });

  const mkPos = (over) => Position.create({
    userId: user._id, accountId: acc._id, instrumentId: new mongoose.Types.ObjectId(), symbol: 'RELIANCE',
    side: 'BUY', quantity: '10', entryPrice: '1300', status: 'OPEN', openedAt: new Date(), ...over,
  });
  const mkOrder = (over) => Order.create({
    userId: user._id, accountId: acc._id, instrumentId: new mongoose.Types.ObjectId(), symbol: 'RELIANCE',
    side: 'BUY', type: 'LIMIT', quantity: '5', price: '1250', status: 'PENDING', lockedMargin: '0', ...over,
  });

  const exDate = new Date('2026-11-26T00:00:00Z');
  const squareOffAt = new Date('2026-11-25T09:30:00Z');
  const inWindow = new Date('2026-11-25T10:00:00Z').getTime();
  const sweep = (now) => worker._checkCorporateActionSquareOff({ now, force: true });

  let passed = 0;
  const step = (name) => { passed += 1; console.log(`✓ ${name}`); };

  try {
    const ca = await CorporateAction.create({ symbol: 'RELIANCE', type: 'DIVIDEND', amount: '10', exDate, squareOffAt });
    const pos = await mkPos({});
    const other = await mkPos({ symbol: 'TCS' });
    const resting = await mkOrder({});
    const reducing = await mkOrder({ type: 'STOP', side: 'SELL', stopPrice: '1200', price: null, reduceOnly: true });

    // Rule off (it is on by default now, so turn it off explicitly).
    await tradingRules.setRules({ corporateActionSquareOff: 0 }, null);
    let r = await sweep(inWindow);
    assert.deepStrictEqual(r, { closed: 0, cancelled: 0 });
    assert.strictEqual((await Position.findById(pos._id).lean()).status, 'OPEN');
    step('rule off: nothing is squared off');

    await tradingRules.setRules({ corporateActionSquareOff: 1 }, null);

    // Before the window / from the ex-date.
    r = await sweep(squareOffAt.getTime() - 60_000);
    assert.deepStrictEqual(r, { closed: 0, cancelled: 0 });
    r = await sweep(exDate.getTime());
    assert.deepStrictEqual(r, { closed: 0, cancelled: 0 });
    step('outside the window: nothing');

    // Inside the window.
    r = await sweep(inWindow);
    assert.deepStrictEqual(r, { closed: 1, cancelled: 1 });
    const p = await Position.findById(pos._id).lean();
    assert.strictEqual(p.status, 'CLOSED');
    assert.strictEqual(p.closeReason, 'CORPORATE_ACTION');
    assert.strictEqual((await Position.findById(other._id).lean()).status, 'OPEN', 'other symbol untouched');
    const o = await Order.findById(resting._id).lean();
    assert.strictEqual(o.status, 'CANCELLED');
    assert.ok(/Corporate action: dividend \(ex-date 26 Nov 2026\)/.test(o.cancellationReason), o.cancellationReason);
    assert.deepStrictEqual(routedCancels, [String(resting._id)], 'the cancel went through the router (book/LP)');
    assert.strictEqual((await Order.findById(reducing._id).lean()).status, 'PENDING', 'reduce-only order untouched');
    const closing = submitted.find((x) => x.symbol === 'RELIANCE');
    assert.ok(closing && closing.side === 'SELL' && closing.closeOnly && closing.reduceOnly && closing.type === 'MARKET');
    const note = await Notification.findOne({ userId: user._id }).lean();
    assert.ok(note && /ahead of the dividend \(ex-date 26 Nov 2026\)/.test(note.message), note && note.message);
    const caAfter = await CorporateAction.findById(ca._id).lean();
    assert.strictEqual(caAfter.squaredOffCount, 1);
    assert.strictEqual(caAfter.squaredOffAt.getTime(), inWindow);
    step('inside the window: position closed, opening order cancelled, client told, action counted');

    // Second sweep.
    r = await sweep(inWindow + 120_000);
    assert.deepStrictEqual(r, { closed: 0, cancelled: 0 });
    assert.strictEqual((await CorporateAction.findById(ca._id).lean()).squaredOffCount, 1);
    step('a second sweep finds nothing more');

    // Applied action: nothing, even with a fresh open position.
    const late = await mkPos({});
    await CorporateAction.updateOne({ _id: ca._id }, { $set: { applied: true } });
    r = await sweep(inWindow + 240_000);
    assert.deepStrictEqual(r, { closed: 0, cancelled: 0 });
    assert.strictEqual((await Position.findById(late._id).lean()).status, 'OPEN');
    step('an applied action squares nothing off');

    // Max holding through the shared helpers.
    await tradingRules.setRules({ maxHoldingDays: 14 }, null);
    const old = await mkPos({ symbol: 'INFY', openedAt: new Date(Date.now() - 20 * 24 * 60 * 60 * 1000) });
    const mh = await worker._checkMaxHolding({ force: true });
    assert.ok(mh.closed >= 1, `closed ${mh.closed}`);
    const oldAfter = await Position.findById(old._id).lean();
    assert.strictEqual(oldAfter.status, 'CLOSED');
    assert.strictEqual(oldAfter.closeReason, 'MAX_HOLDING_PERIOD');
    assert.strictEqual((await Position.findById(late._id).lean()).status, 'OPEN', 'a fresh position is not held too long');
    step('max holding still squares off a position held past the limit');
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
