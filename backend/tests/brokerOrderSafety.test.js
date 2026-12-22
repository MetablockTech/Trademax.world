/**
 * The safety rules on the Trade page → user's own broker path.
 *
 * Run:  node tests/brokerOrderSafety.test.js
 *
 * No network, no database. Every case here is one that was WRONG in this
 * codebase, not a hypothetical: a broker order skipping every compliance gate,
 * a close squaring off the wrong product leg, and a forex order sitting
 * unreconciled because the sweep only asked whether the Indian market was open.
 */

process.env.NODE_ENV = 'test';
process.env.BROKER_ENCRYPTION_KEY = process.env.BROKER_ENCRYPTION_KEY || 'a'.repeat(64);
process.env.BROKER_SYNC_ENABLED = 'false';
process.env.BROKER_LOG_PERSIST = 'false';

const assert = require('assert');

let passed = 0;
let failed = 0;
const results = [];

async function test(name, fn) {
  try {
    await fn();
    passed++;
    results.push(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    results.push(`  ✗ ${name}\n      ${err.message.split('\n')[0]}`);
  }
}

function section(name) { results.push(`\n${name}`); }

/** Assert that `fn` rejects, and with the expected platform error code. */
async function rejectsWithCode(fn, code) {
  let thrown = null;
  try { await fn(); } catch (e) { thrown = e; }
  assert.ok(thrown, `expected a rejection with code ${code}, got none`);
  assert.strictEqual(thrown.code, code, `expected ${code}, got ${thrown.code} (${thrown.message})`);
  return thrown;
}

(async () => {
  // ══ 1. Every gate on new exposure, on the broker path too ═══════════
  //
  // orderController returns into brokerExecution before orderRouter.routeOrder
  // is ever reached, and routeOrder was the only place these were enforced. A
  // user could therefore pick "Broker" in the order form and place an order on
  // a stopped-out account, a suspended account, a disabled instrument or a
  // symbol an admin had blocked for them — on the one venue where the fill is
  // real money in their own brokerage account.
  section('assertMayTrade — the gates a broker order used to skip');

  const { assertMayTrade } = require('../src/services/orderRouter.service');

  // Volume limits stay off in these fixtures so the assertions are about the
  // gates themselves; the limiters short-circuit before any DB read when the
  // instrument does not enable them.
  const okAccount = () => ({ isActive: true, isTradingEnabled: true, status: 'ACTIVE', planSuspendedAt: null });
  const okInstrument = () => ({ symbol: 'EURUSD', isActive: true, tradingEnabled: true });
  const openOrder = { side: 'BUY', quantity: '0.01', closeOnly: false, reduceOnly: false };

  await test('lets a clean order through', async () => {
    await assertMayTrade({ account: okAccount(), instrument: okInstrument(), user: {}, order: openOrder });
  });

  await test('refuses a stopped-out account', async () => {
    await rejectsWithCode(
      () => assertMayTrade({
        account: { ...okAccount(), status: 'STOPPED_OUT' }, instrument: okInstrument(), user: {}, order: openOrder,
      }),
      'ACCOUNT_STOPPED_OUT',
    );
  });

  await test('refuses an instrument an admin disabled', async () => {
    await rejectsWithCode(
      () => assertMayTrade({
        account: okAccount(), instrument: { ...okInstrument(), tradingEnabled: false }, user: {}, order: openOrder,
      }),
      'TRADING_DISABLED_FOR_INSTRUMENT',
    );
  });

  await test('refuses a symbol blocked for THIS user', async () => {
    await rejectsWithCode(
      () => assertMayTrade({
        account: okAccount(),
        instrument: okInstrument(),
        user: { blockedInstruments: ['EURUSD'] },
        order: openOrder,
      }),
      'INSTRUMENT_BLOCKED',
    );
  });

  await test('the block list is read from the user actually passed in', async () => {
    // The extraction first kept referring to the `user` parameter while the
    // resolved document was bound to another name, so a caller that passed
    // only a userId silently skipped this list. Pinning the positive case
    // means a reference that stops resolving fails here instead of in prod.
    await assertMayTrade({
      account: okAccount(), instrument: okInstrument(), user: { blockedInstruments: ['GOLD'] }, order: openOrder,
    });
  });

  await test('refuses an inactive account', async () => {
    await rejectsWithCode(
      () => assertMayTrade({
        account: { ...okAccount(), isActive: false }, instrument: okInstrument(), user: {}, order: openOrder,
      }),
      'ACCOUNT_INACTIVE',
    );
  });

  await test('refuses an account with trading switched off', async () => {
    await rejectsWithCode(
      () => assertMayTrade({
        account: { ...okAccount(), isTradingEnabled: false }, instrument: okInstrument(), user: {}, order: openOrder,
      }),
      'TRADING_DISABLED',
    );
  });

  await test('refuses a blocked account', async () => {
    await rejectsWithCode(
      () => assertMayTrade({
        account: { ...okAccount(), status: 'BLOCKED' }, instrument: okInstrument(), user: {}, order: openOrder,
      }),
      'ACCOUNT_BLOCKED',
    );
  });

  await test('refuses an account suspended over its plan cap', async () => {
    await rejectsWithCode(
      () => assertMayTrade({
        account: { ...okAccount(), planSuspendedAt: new Date() }, instrument: okInstrument(), user: {}, order: openOrder,
      }),
      'ACCOUNT_PLAN_SUSPENDED',
    );
  });

  await test('refuses an inactive instrument', async () => {
    await rejectsWithCode(
      () => assertMayTrade({
        account: okAccount(), instrument: { ...okInstrument(), isActive: false }, user: {}, order: openOrder,
      }),
      'INSTRUMENT_INACTIVE',
    );
  });

  // Closing must never be blocked. An admin freezing an account or disabling an
  // instrument would otherwise trap a trader in an open position they cannot
  // exit — the one failure mode worse than letting a close through.
  for (const flag of ['closeOnly', 'reduceOnly']) {
    await test(`a ${flag} order passes every gate that blocks opening`, async () => {
      await assertMayTrade({
        account: { ...okAccount(), status: 'STOPPED_OUT', isTradingEnabled: false, planSuspendedAt: new Date() },
        instrument: { ...okInstrument(), tradingEnabled: false, isActive: false },
        user: { blockedInstruments: ['EURUSD'] },
        order: { ...openOrder, [flag]: true },
      });
    });
  }

  // ══ 2. Which position a close actually closes ═══════════════════════
  section('_selectLeg — the position a close resolves to');

  const { _selectLeg } = require('../src/services/broker/brokerOrder.service');

  // The real shape: on an Indian broker `securityId` is the instrument TOKEN,
  // so the intraday and the delivery leg of one symbol carry the same value.
  const RELIANCE_MIS = { symbol: 'RELIANCE', exchange: 'NSE', securityId: '2885', product: 'INTRADAY', side: 'BUY', qty: 10 };
  const RELIANCE_CNC = { symbol: 'RELIANCE', exchange: 'NSE', securityId: '2885', product: 'DELIVERY', side: 'BUY', qty: 5 };

  await test('the shared token alone leaves BOTH Indian legs matching', () => {
    const legs = _selectLeg([RELIANCE_MIS, RELIANCE_CNC], { positionId: '2885', symbol: 'RELIANCE' });
    assert.strictEqual(legs.length, 2, 'ambiguity must be reported, not silently resolved to the first row');
  });

  await test('the product tells the intraday leg from the delivery one', () => {
    const legs = _selectLeg([RELIANCE_MIS, RELIANCE_CNC], { positionId: '2885', symbol: 'RELIANCE', product: 'DELIVERY' });
    assert.strictEqual(legs.length, 1);
    assert.strictEqual(legs[0].product, 'DELIVERY');
    assert.strictEqual(legs[0].qty, 5);
  });

  await test('productType is accepted as well as product', () => {
    const legs = _selectLeg([RELIANCE_MIS, RELIANCE_CNC], { symbol: 'RELIANCE', productType: 'INTRADAY' });
    assert.strictEqual(legs.length, 1);
    assert.strictEqual(legs[0].qty, 10);
  });

  await test('exchange separates two venues that share a symbol string', () => {
    // It was passed in by the controller and never read, so an NFO row could
    // answer for an NSE one.
    const nfo = { symbol: 'RELIANCE', exchange: 'NFO', securityId: '77777', product: 'INTRADAY', side: 'BUY', qty: 1 };
    const legs = _selectLeg([RELIANCE_MIS, nfo], { symbol: 'RELIANCE', exchange: 'NFO' });
    assert.strictEqual(legs.length, 1);
    assert.strictEqual(legs[0].exchange, 'NFO');
  });

  await test('an MT ticket picks exactly one leg of a hedge', () => {
    // On a hedging account one symbol holds several independent positions, and
    // each carries its OWN ticket — this is the case the id genuinely resolves.
    const long = { symbol: 'EURUSD', exchange: '', securityId: '111', product: '', side: 'BUY', qty: 0.01 };
    const short = { symbol: 'EURUSD', exchange: '', securityId: '222', product: '', side: 'SELL', qty: 0.02 };
    const legs = _selectLeg([long, short], { positionId: '222', symbol: 'EURUSD' });
    assert.strictEqual(legs.length, 1);
    assert.strictEqual(legs[0].side, 'SELL');
  });

  await test('a hedged symbol with no ticket stays ambiguous', () => {
    const long = { symbol: 'EURUSD', securityId: '111', side: 'BUY', qty: 0.01 };
    const short = { symbol: 'EURUSD', securityId: '222', side: 'SELL', qty: 0.02 };
    assert.strictEqual(_selectLeg([long, short], { symbol: 'EURUSD' }).length, 2);
  });

  await test('a flat leg is never a close target', () => {
    const flat = { symbol: 'RELIANCE', exchange: 'NSE', securityId: '2885', product: 'INTRADAY', side: 'FLAT', qty: 0 };
    const legs = _selectLeg([flat, RELIANCE_CNC], { symbol: 'RELIANCE' });
    assert.strictEqual(legs.length, 1);
    assert.strictEqual(legs[0].product, 'DELIVERY');
  });

  await test('a filter that matches nothing is dropped, not enforced', () => {
    // A broker that reports no product, or spells it differently from the row
    // the screen was built from, must not turn a close into "not found".
    const noProduct = { symbol: 'RELIANCE', exchange: 'NSE', securityId: '2885', product: '', side: 'BUY', qty: 7 };
    const legs = _selectLeg([noProduct], { symbol: 'RELIANCE', product: 'DELIVERY' });
    assert.strictEqual(legs.length, 1);
    assert.strictEqual(legs[0].qty, 7);
  });

  await test('an unknown symbol matches nothing', () => {
    assert.strictEqual(_selectLeg([RELIANCE_MIS], { symbol: 'INFY' }).length, 0);
    assert.strictEqual(_selectLeg([], { symbol: 'RELIANCE' }).length, 0);
    assert.strictEqual(_selectLeg(null, { symbol: 'RELIANCE' }).length, 0);
  });

  await test('no symbol and no id matches nothing rather than everything', () => {
    assert.strictEqual(_selectLeg([RELIANCE_MIS, RELIANCE_CNC], {}).length, 0);
  });

  // ══ 3. Which markets the reconciliation sweep runs for ══════════════
  //
  // The sweep asked one question — "is any Indian exchange open?" — and skipped
  // entirely when the answer was no. FOREX is broker-routable and trades about
  // 120 hours a week against the Indian cash session's ~31, so for most of the
  // forex week nothing but the WebSocket kept a MetaApi order in step with the
  // broker. The sweep exists precisely because a socket update can be dropped.
  section('_openMarkets — the reconciliation sweep window');

  const { _openMarkets } = require('../src/services/broker/orderReconciliation.service');
  const at = (iso) => _openMarkets(new Date(iso));

  await test('an Indian trading hour has both Indian and forex open', () => {
    // Wed 2026-09-23 04:30 UTC = 10:00 IST, inside the NSE cash session.
    const m = at('2026-09-23T04:30:00Z');
    assert.ok(m.includes('INDIAN'), 'INDIAN missing during the NSE session');
    assert.ok(m.includes('FOREX'), 'FOREX missing during the NSE session');
  });

  await test('forex still reconciles when every Indian exchange is shut', () => {
    // Tue 2026-09-22 21:00 UTC = 02:30 IST Wed. The old gate skipped the whole
    // sweep here, which is the bug: an MT order filled overnight stayed PENDING
    // on the platform until the Indian market opened.
    const m = at('2026-09-22T21:00:00Z');
    assert.ok(!m.includes('INDIAN'), 'no Indian exchange trades at 02:30 IST');
    assert.ok(m.includes('FOREX'), 'forex trades through the Indian night and must be swept');
  });

  await test('the forex weekend closes forex but not crypto', () => {
    // Saturday — outside Sun 22:00 → Fri 22:00 UTC.
    const m = at('2026-09-26T12:00:00Z');
    assert.ok(!m.includes('FOREX'), 'forex is shut on Saturday');
    assert.ok(!m.includes('INDIAN'), 'Indian exchanges are shut on Saturday');
    assert.ok(m.includes('CRYPTO'), 'crypto is 24/7');
  });

  await test('the sweep window is never empty, so nothing is stranded', () => {
    for (const iso of [
      '2026-09-20T03:00:00Z', // Sunday, before the forex open
      '2026-09-21T23:00:00Z', // Monday night UTC
      '2026-09-25T22:30:00Z', // Friday, after the forex close
    ]) {
      assert.ok(at(iso).length > 0, `no market open at ${iso}`);
    }
  });

  // ══ Report ═════════════════════════════════════════════════════════
  console.log(results.join('\n'));
  console.log(`\n${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
