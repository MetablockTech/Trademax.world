/**
 * Profit reversal — against a real (local, scratch) MongoDB.
 *
 * Run:  node tests/profitReversal.test.js
 *
 * Uses mongodb://127.0.0.1:27017/profit_reversal_scratch_test — hardcoded,
 * never MONGODB_URI — and drops it before and after. Skips (exit 0) when no
 * local Mongo answers.
 *
 * What must hold:
 *   • the trade's realised profit leaves the wallet as an ADJUSTMENT; the
 *     brokerage stays charged; the trade is marked reversed;
 *   • a second reversal is refused while one is active;
 *   • a partial amount works, more than the profit is refused;
 *   • a losing or open trade cannot be reversed;
 *   • a balance short of the amount is refused and nothing changes;
 *   • undo credits it back, and the trade can then be reversed again with a
 *     fresh ledger key.
 */
const assert = require('assert');
const mongoose = require('mongoose');

const SCRATCH = 'mongodb://127.0.0.1:27017/profit_reversal_scratch_test';

const User = require('../src/models/User');
const TradingAccount = require('../src/models/TradingAccount');
const Position = require('../src/models/Position');
const { Wallet, WalletLedger } = require('../src/models/Wallet');
const walletService = require('../src/services/walletService');
const reversal = require('../src/services/profitReversal.service');

const rejects = async (p, code) => {
  try { await p; } catch (e) { assert.strictEqual(e.code, code, `expected ${code}, got ${e.code} (${e.message})`); return; }
  assert.fail(`expected ${code}`);
};

(async () => {
  try {
    await mongoose.connect(SCRATCH, { serverSelectionTimeoutMS: 2000 });
  } catch (e) {
    console.log('SKIP — no local MongoDB on 27017:', e.message);
    process.exit(0);
  }
  await mongoose.connection.dropDatabase();

  const user = await User.create({ email: 'client@x.test', passwordHash: 'x', firstName: 'Ravi' });
  const acc = await TradingAccount.create({ userId: user._id, accountNumber: 'TA0001', baseCurrency: 'USD' });
  await walletService.credit({ userId: user._id, accountId: acc._id, currency: 'USD', amount: '1000', type: 'DEPOSIT', note: 'seed' });

  const mkPos = (over) => Position.create({
    userId: user._id, accountId: acc._id, instrumentId: new mongoose.Types.ObjectId(), symbol: 'EURUSD',
    side: 'BUY', quantity: '0', closedQuantity: '1', entryPrice: '1.1', closePrice: '1.2',
    realizedPnl: '150', commission: '5', status: 'CLOSED', closedAt: new Date(), ...over,
  });
  const balance = async () => Number((await Wallet.findOne({ userId: user._id, accountId: acc._id, currency: 'USD' }).lean()).balance);

  let passed = 0;
  const step = (name) => { passed += 1; console.log(`✓ ${name}`); };

  try {
    const p1 = await mkPos({});
    await rejects(reversal.reverseProfit({ positionId: p1._id, actorId: user._id, reason: '' }), 'REVERSAL_REASON_REQUIRED');
    const r = await reversal.reverseProfit({ positionId: p1._id, actorId: user._id, reason: 'Jobbing — prohibited' });
    assert.strictEqual(r.amount, 150);
    assert.strictEqual(await balance(), 850);
    const led = await WalletLedger.findOne({ referenceId: p1._id, type: 'ADJUSTMENT' }).lean();
    assert.strictEqual(led.amount, '-150');
    assert.strictEqual(led.dedupeKey, `PROFIT_REVERSAL:${p1._id}:1`);
    const after = await Position.findById(p1._id).lean();
    assert.strictEqual(after.profitReversal.active, true);
    assert.strictEqual(after.commission, '5', 'brokerage stays charged');
    step('reverses the full profit, brokerage stays');

    await rejects(reversal.reverseProfit({ positionId: p1._id, actorId: user._id, reason: 'again' }), 'ALREADY_REVERSED');
    assert.strictEqual(await balance(), 850);
    step('a second reversal is refused');

    await reversal.undoReversal({ positionId: p1._id, actorId: user._id });
    assert.strictEqual(await balance(), 1000);
    await rejects(reversal.undoReversal({ positionId: p1._id, actorId: user._id }), 'NOT_REVERSED');
    const again = await reversal.reverseProfit({ positionId: p1._id, actorId: user._id, reason: 'Line trading', amount: '40' });
    assert.strictEqual(again.amount, 40);
    assert.strictEqual(await balance(), 960);
    assert.ok(await WalletLedger.exists({ dedupeKey: `PROFIT_REVERSAL:${p1._id}:2` }));
    step('undo credits back; a new reversal uses a fresh key');

    const p2 = await mkPos({ realizedPnl: '200' });
    await rejects(reversal.reverseProfit({ positionId: p2._id, actorId: user._id, reason: 'x y z', amount: '250' }), 'VALIDATION_ERROR');
    const loss = await mkPos({ realizedPnl: '-20' });
    await rejects(reversal.reverseProfit({ positionId: loss._id, actorId: user._id, reason: 'x y z' }), 'NO_PROFIT');
    const open = await mkPos({ status: 'OPEN', quantity: '1' });
    await rejects(reversal.reverseProfit({ positionId: open._id, actorId: user._id, reason: 'x y z' }), 'TRADE_NOT_CLOSED');
    step('over-amount, loss and open trades refused');

    const big = await mkPos({ realizedPnl: '5000' });
    await rejects(reversal.reverseProfit({ positionId: big._id, actorId: user._id, reason: 'Fatka trade' }), 'INSUFFICIENT_FUNDS');
    assert.strictEqual(await balance(), 960);
    const bigAfter = await Position.findById(big._id).lean();
    assert.strictEqual(bigAfter.profitReversal.active, false, 'trade put back');
    assert.strictEqual(bigAfter.profitReversal.count, 0);
    step('short balance refused, nothing changes');

    console.log(`\n${passed}/5 passed`);
  } catch (e) {
    console.error('✗', e.message);
    process.exitCode = 1;
  } finally {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
})();
