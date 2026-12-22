/**
 * Broker house rules, security ban, profit reversal levels and Signals &
 * Research — the parts that are pure logic.
 *
 * Run:  node tests/forexRules.test.js
 *
 * No database: Signal / Instrument are in-memory fakes where needed.
 *
 * What must hold:
 *   • Trading Rules: every rule is ON at the client spec's values until the
 *     broker saves its own (a rule missing from a saved value takes its
 *     default; 0 turns one off); bad input is refused, not clamped; a
 *     margin-call level must sit above the stop-out level; the stop-out level
 *     is 10 with nothing saved even when DEFAULT_STOP_OUT_LEVEL says 50;
 *   • no hedging: an order opposite to an open position in the same symbol
 *     on the same account is refused with the rule on; a reducing order, the
 *     same side, another symbol / account, and the rule off all pass;
 *   • a symbol disabled by the Manager refuses opening orders, not closes;
 *   • the opening-minutes block counts from the session's open (NSE 09:15 IST,
 *     FX Sun 22:00 UTC) and is null when the market is shut or 24/7;
 *   • pending orders are refused only inside the window, MARKET and closes
 *     always pass;
 *   • a banned security refuses new exposure and lets a close through;
 *   • technicals: a steady uptrend reads BUY with a long setup (stop below,
 *     targets above, ascending); a downtrend the mirror;
 *   • signal levels must match the side; the tracker counts targets, closes
 *     on the last one, on the stop and on expiry.
 */
const assert = require('assert');
const path = require('path');

const SRC = path.join(__dirname, '..', 'src');
const fake = (rel, exportsObj) => {
  const file = require.resolve(path.join(SRC, rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports: exportsObj };
};

// systemSettings fake: one in-memory map, no tenants.
const store = new Map();
fake('services/systemSettings.service.js', {
  getSetting: async (k) => store.get(k),
  setSetting: async (k, v) => { store.set(k, v); return v; },
});

// Signal fake for the tracker.
const signalDocs = [];
fake('models/Signal.js', {
  find: () => ({ setOptions() { return this; }, limit: async () => signalDocs.filter((s) => s.status === 'ACTIVE') }),
});
fake('models/Instrument.js', { find: () => ({ select() { return this; }, lean: async () => [] }), findOne: () => ({ select() { return this; }, lean: async () => null }) });

// Position fake for the hedging check: matches { accountId, symbol, side, status }.
const positionDocs = [];
fake('models/Position.js', {
  findOne: (q) => {
    const hit = positionDocs.find((p) => String(p.accountId) === String(q.accountId)
      && p.symbol === q.symbol && p.side === q.side && p.status === q.status) || null;
    return { select() { return this; }, lean: async () => hit };
  },
});

// CorporateAction fake: evaluates the square-off window query against a list.
const corpDocs = [];
const lteOk = (v, c) => (c.$lte === undefined || (v != null && v <= c.$lte)) && (c.$gt === undefined || (v != null && v > c.$gt)) && (c.$ne === undefined || v !== c.$ne);
fake('models/CorporateAction.js', {
  findOne: (q) => {
    const hit = corpDocs
      .filter((d) => d.symbol === q.symbol && d.applied === q.applied && lteOk(d.squareOffAt, q.squareOffAt) && lteOk(d.exDate, q.exDate))
      .sort((a, b) => a.exDate - b.exDate)[0] || null;
    return { sort() { return this; }, lean: async () => hit };
  },
});

const rules = require('../src/services/tradingRules.service');
const marketHours = require('../src/services/marketHours');
const { assertNotBanned, assertTradingEnabled } = require('../src/services/orderRouter.service');
const { analyse } = require('../src/services/technicals.service');
const signals = require('../src/services/signal.service');
const corp = require('../src/services/corporateActions.service');

const results = [];
const test = async (name, fn) => {
  try { await fn(); results.push(['ok', name]); } catch (e) { results.push(['FAIL', name, e]); }
};
const rejects = async (p, code) => {
  try { await p; } catch (e) { assert.strictEqual(e.code, code, `expected ${code}, got ${e.code} (${e.message})`); return; }
  assert.fail(`expected ${code}`);
};

(async () => {
  const SPEC = {
    openingPendingBlockMinutes: 1, maxHoldingDays: 14, stopOutLevel: 10, marginCallLevel: 50, minWeeklyTrades: 10,
    blockAdvanceStopLoss: 1, corporateActionSquareOff: 1, blockHedging: 1,
  };

  await test('rules default ON at the spec values when nothing is saved', async () => {
    store.clear();
    assert.deepStrictEqual(await rules.getRules(), SPEC);
    assert.deepStrictEqual({ ...rules.DEFAULTS }, SPEC);
    assert.strictEqual(await rules.hasSavedRules(), false);
    // The platform default for the key (systemSettings DEFAULTS) is "nothing saved" too.
    assert.deepStrictEqual(rules.normalize({}), SPEC);
  });

  await test('rules: a saved value wins; a rule it does not carry takes its default', async () => {
    store.clear();
    // Saved before blockHedging existed, levels left blank, two rules turned off.
    store.set(rules.KEY, {
      openingPendingBlockMinutes: 0, maxHoldingDays: 30, stopOutLevel: null, marginCallLevel: '', minWeeklyTrades: 0,
      blockAdvanceStopLoss: 0, corporateActionSquareOff: 1,
    });
    assert.deepStrictEqual(await rules.getRules(), {
      openingPendingBlockMinutes: 0, maxHoldingDays: 30, stopOutLevel: 10, marginCallLevel: 50, minWeeklyTrades: 0,
      blockAdvanceStopLoss: 0, corporateActionSquareOff: 1, blockHedging: 1,
    });
    assert.strictEqual(await rules.hasSavedRules(), true);
    store.clear();
  });

  await test('rules: on/off switches take 0 or 1 only', async () => {
    store.clear();
    const saved = await rules.setRules({ blockAdvanceStopLoss: 0, corporateActionSquareOff: 1, blockHedging: 0 }, 'u1');
    assert.strictEqual(saved.blockAdvanceStopLoss, 0);
    assert.strictEqual(saved.corporateActionSquareOff, 1);
    assert.strictEqual(saved.blockHedging, 0);
    assert.strictEqual(saved.maxHoldingDays, 14, 'a field left out is saved as its default');
    await rejects(rules.setRules({ blockAdvanceStopLoss: 2 }), 'VALIDATION_ERROR');
    await rejects(rules.setRules({ corporateActionSquareOff: 0.5 }), 'VALIDATION_ERROR');
    await rejects(rules.setRules({ blockHedging: 3 }), 'VALIDATION_ERROR');
    store.clear();
  });

  await test('rules: valid save, bad input refused', async () => {
    const saved = await rules.setRules({ openingPendingBlockMinutes: 1, maxHoldingDays: 14, stopOutLevel: 10, marginCallLevel: 50, minWeeklyTrades: 10 }, 'u1');
    assert.strictEqual(saved.maxHoldingDays, 14);
    assert.strictEqual(saved.stopOutLevel, 10);
    await rejects(rules.setRules({ maxHoldingDays: -1 }), 'VALIDATION_ERROR');
    await rejects(rules.setRules({ openingPendingBlockMinutes: 1.5 }), 'VALIDATION_ERROR');
    await rejects(rules.setRules({ stopOutLevel: 50, marginCallLevel: 40 }), 'VALIDATION_ERROR');
    // Margin call left out → its default (50), which is not above a stop-out of 60.
    await rejects(rules.setRules({ stopOutLevel: 60 }), 'VALIDATION_ERROR');
    assert.strictEqual((await rules.getRules()).maxHoldingDays, 14, 'a refused save changes nothing');
  });

  await test('levelsFor: broker levels, else the spec defaults — never the env', async () => {
    const env = { s: process.env.DEFAULT_STOP_OUT_LEVEL, c: process.env.DEFAULT_MARGIN_CALL_LEVEL };
    process.env.DEFAULT_STOP_OUT_LEVEL = '50';
    process.env.DEFAULT_MARGIN_CALL_LEVEL = '80';
    try {
      await rules.setRules({ stopOutLevel: 20, marginCallLevel: 70 }, 'u1');
      assert.deepStrictEqual(await rules.levelsFor(null), { stopLevel: 20, callLevel: 70 });
      store.clear();
      assert.deepStrictEqual(await rules.levelsFor(null), { stopLevel: 10, callLevel: 50 }, 'nothing saved → 10 %, not the env 50 %');
      store.set(rules.KEY, { stopOutLevel: null, marginCallLevel: null });
      assert.deepStrictEqual(await rules.levelsFor(null), { stopLevel: 10, callLevel: 50 }, 'saved blank → the default');
      // A stored call level at/under the stop level is lifted above it.
      store.set(rules.KEY, { stopOutLevel: 60 });
      assert.deepStrictEqual(await rules.levelsFor(null), { stopLevel: 60, callLevel: 90 });
      assert.deepStrictEqual(rules.serverLevels(), { stopOutLevel: 10, marginCallLevel: 50 });
    } finally {
      if (env.s === undefined) delete process.env.DEFAULT_STOP_OUT_LEVEL; else process.env.DEFAULT_STOP_OUT_LEVEL = env.s;
      if (env.c === undefined) delete process.env.DEFAULT_MARGIN_CALL_LEVEL; else process.env.DEFAULT_MARGIN_CALL_LEVEL = env.c;
      store.clear();
    }
  });

  await test('minutesSinceOpen: NSE, FX and closed', async () => {
    const nse = { exchange: 'NSE' };
    // Tue 2026-11-24 09:15:30 IST = 03:45:30 UTC
    assert.strictEqual(marketHours.minutesSinceOpen(nse, new Date('2026-11-24T03:45:30Z')), 0);
    assert.strictEqual(marketHours.minutesSinceOpen(nse, new Date('2026-11-24T03:50:00Z')), 5);
    assert.strictEqual(marketHours.minutesSinceOpen(nse, new Date('2026-11-24T02:00:00Z')), null, 'before open');
    const fx = { category: 'FOREX' };
    assert.strictEqual(marketHours.minutesSinceOpen(fx, new Date('2026-11-22T22:00:30Z')), 0, 'Sun 22:00 UTC');
    assert.strictEqual(marketHours.minutesSinceOpen(fx, new Date('2026-11-21T12:00:00Z')), null, 'Saturday');
    assert.strictEqual(marketHours.minutesSinceOpen({ category: 'CRYPTO' }, new Date()), null, '24/7');
  });

  await test('opening block: pending refused in the window only', async () => {
    store.set(rules.KEY, { openingPendingBlockMinutes: 1 });
    const nse = { exchange: 'NSE', symbol: 'NIFTY' };
    const at = new Date('2026-11-24T03:45:20Z'); // 09:15:20 IST
    await rejects(rules.assertPendingAllowedNow({ instrument: nse, type: 'LIMIT', at }), 'PENDING_BLOCKED_AT_OPEN');
    await rejects(rules.assertPendingAllowedNow({ instrument: nse, type: 'STOP', at }), 'PENDING_BLOCKED_AT_OPEN');
    await rules.assertPendingAllowedNow({ instrument: nse, type: 'MARKET', at });
    await rules.assertPendingAllowedNow({ instrument: nse, type: 'LIMIT', isReducing: true, at });
    await rules.assertPendingAllowedNow({ instrument: nse, type: 'LIMIT', at: new Date('2026-11-24T03:47:00Z') });
    store.set(rules.KEY, { openingPendingBlockMinutes: 0 }); // turned off
    await rules.assertPendingAllowedNow({ instrument: nse, type: 'LIMIT', at });
    store.clear(); // nothing saved → the 1-minute default applies
    await rejects(rules.assertPendingAllowedNow({ instrument: nse, type: 'LIMIT', at }), 'PENDING_BLOCKED_AT_OPEN');
  });

  await test('security under ban: open refused, close allowed', async () => {
    const inst = { symbol: 'IDEA', isBanned: true, banMeta: { note: 'F&O ban' } };
    assert.throws(() => assertNotBanned(inst, { closeOnly: false }), (e) => e.code === 'SECURITY_UNDER_BAN' && /F&O ban/.test(e.message));
    assertNotBanned(inst, { closeOnly: true });
    assertNotBanned(inst, { reduceOnly: true });
    assertNotBanned({ symbol: 'X', isBanned: false }, {});
  });

  await test('disabled symbol: opening orders refused, closes allowed', async () => {
    const inst = { symbol: 'BTCUSD', tradingEnabled: false };
    assert.throws(() => assertTradingEnabled(inst, { closeOnly: false, reduceOnly: false }),
      (e) => e.code === 'TRADING_DISABLED_FOR_INSTRUMENT' && e.statusCode === 403 && /close existing positions/.test(e.message));
    assert.throws(() => assertTradingEnabled(inst, {}), (e) => e.code === 'TRADING_DISABLED_FOR_INSTRUMENT');
    assertTradingEnabled(inst, { closeOnly: true });
    assertTradingEnabled(inst, { reduceOnly: true });
    assertTradingEnabled({ symbol: 'EURUSD', tradingEnabled: true }, {});
    assertTradingEnabled({ symbol: 'EURUSD' }, {}); // not set → enabled
  });

  await test('no hedging: opposite open position refused; close, same side, other symbol/account and rule off pass', async () => {
    store.clear(); // nothing saved → on by default
    positionDocs.length = 0;
    positionDocs.push({ accountId: 'a1', symbol: 'EURUSD', side: 'BUY', status: 'OPEN' });
    await rejects(rules.assertNoHedge({ accountId: 'a1', symbol: 'EURUSD', side: 'SELL' }), 'HEDGING_NOT_PERMITTED');
    try { await rules.assertNoHedge({ accountId: 'a1', symbol: 'EURUSD', side: 'SELL' }); } catch (e) {
      assert.strictEqual(e.statusCode, 400);
      assert.ok(/close that position/.test(e.message) && /BUY position in EURUSD/.test(e.message), e.message);
      assert.ok(e.message.length <= 180, `message is ${e.message.length} chars`);
    }
    await rules.assertNoHedge({ accountId: 'a1', symbol: 'EURUSD', side: 'SELL', isReducing: true }); // the close
    await rules.assertNoHedge({ accountId: 'a1', symbol: 'EURUSD', side: 'BUY' });  // adding to it
    await rules.assertNoHedge({ accountId: 'a1', symbol: 'GBPUSD', side: 'SELL' }); // another symbol
    await rules.assertNoHedge({ accountId: 'a2', symbol: 'EURUSD', side: 'SELL' }); // another account
    positionDocs[0].status = 'CLOSED';
    await rules.assertNoHedge({ accountId: 'a1', symbol: 'EURUSD', side: 'SELL' }); // nothing open
    positionDocs[0].status = 'OPEN';
    store.set(rules.KEY, { blockHedging: 0 });
    await rules.assertNoHedge({ accountId: 'a1', symbol: 'EURUSD', side: 'SELL' }); // rule off
    store.set(rules.KEY, { blockHedging: 1 });
    await rejects(rules.assertNoHedge({ accountId: 'a1', symbol: 'EURUSD', side: 'SELL' }), 'HEDGING_NOT_PERMITTED');
    positionDocs.length = 0;
    store.clear();
  });

  await test('advance stop loss: opening STOP refused only with the rule on', async () => {
    store.set(rules.KEY, { blockAdvanceStopLoss: 0 });
    await rules.assertAdvanceStopAllowed({ type: 'STOP' }); // rule off
    store.clear(); // nothing saved → on by default
    await rejects(rules.assertAdvanceStopAllowed({ type: 'STOP' }), 'ADVANCE_STOP_LOSS_NOT_PERMITTED');
    store.set(rules.KEY, { blockAdvanceStopLoss: 1 });
    await rejects(rules.assertAdvanceStopAllowed({ type: 'STOP' }), 'ADVANCE_STOP_LOSS_NOT_PERMITTED');
    await rules.assertAdvanceStopAllowed({ type: 'STOP', isReducing: true }); // SL on an open position
    await rules.assertAdvanceStopAllowed({ type: 'LIMIT' });
    await rules.assertAdvanceStopAllowed({ type: 'MARKET' });
    store.clear();
  });

  await test('corporate action: default square-off is 15:00 IST on the last weekday before the ex-date', async () => {
    // Ex-date Thu 26 Nov 2026 → Wed 25 Nov 15:00 IST = 09:30 UTC.
    assert.strictEqual(corp.defaultSquareOffAt('2026-11-26').toISOString(), '2026-11-25T09:30:00.000Z');
    // Ex-date Mon 30 Nov → Fri 27 Nov.
    assert.strictEqual(corp.defaultSquareOffAt('2026-11-30').toISOString(), '2026-11-27T09:30:00.000Z');
    // Ex-date given as IST midnight (18:30 UTC the day before) reads as the same IST day.
    assert.strictEqual(corp.defaultSquareOffAt('2026-11-29T18:30:00Z').toISOString(), '2026-11-27T09:30:00.000Z');
    assert.strictEqual(corp.exDateLabel('2026-11-29T18:30:00Z'), '30 Nov 2026');
    assert.throws(() => corp.defaultSquareOffAt('nope'));
  });

  await test('corporate action: symbol close-only inside the window, with the rule on', async () => {
    store.clear();
    corpDocs.length = 0;
    corpDocs.push({
      symbol: 'RELIANCE', type: 'DIVIDEND', applied: false,
      squareOffAt: new Date('2026-11-25T09:30:00Z'), exDate: new Date('2026-11-26T00:00:00Z'),
    });
    const inst = { symbol: 'RELIANCE' };
    const inWindow = new Date('2026-11-25T10:00:00Z');
    store.set(rules.KEY, { corporateActionSquareOff: 0 });
    await rules.assertNoCorporateActionSquareOff({ instrument: inst, at: inWindow }); // rule off
    store.clear(); // nothing saved → on by default
    await rejects(rules.assertNoCorporateActionSquareOff({ instrument: inst, at: inWindow }), 'CORPORATE_ACTION_CLOSE_ONLY');
    store.set(rules.KEY, { corporateActionSquareOff: 1 });
    await rejects(rules.assertNoCorporateActionSquareOff({ instrument: inst, at: inWindow }), 'CORPORATE_ACTION_CLOSE_ONLY');
    try { await rules.assertNoCorporateActionSquareOff({ instrument: inst, at: inWindow }); } catch (e) {
      assert.ok(/dividend \(ex-date 26 Nov 2026\)/.test(e.message), e.message);
    }
    await rules.assertNoCorporateActionSquareOff({ instrument: inst, at: inWindow, isReducing: true });
    await rules.assertNoCorporateActionSquareOff({ instrument: inst, at: new Date('2026-11-25T09:00:00Z') }); // before
    await rules.assertNoCorporateActionSquareOff({ instrument: inst, at: new Date('2026-11-26T00:00:00Z') }); // ex-date
    await rules.assertNoCorporateActionSquareOff({ instrument: { symbol: 'TCS' }, at: inWindow });
    corpDocs[0].applied = true;
    await rules.assertNoCorporateActionSquareOff({ instrument: inst, at: inWindow });
    corpDocs.length = 0;
    store.clear();
  });

  const series = (start, step, n) => Array.from({ length: n }, (_, i) => {
    const c = start + step * i + Math.sin(i / 3) * Math.abs(step) * 2;
    return { open: c - step / 2, high: c + Math.abs(step) * 1.5, low: c - Math.abs(step) * 1.5, close: c };
  });

  await test('technicals: uptrend reads BUY with a long setup', async () => {
    const r = analyse(series(100, 0.5, 250), { precision: 2 });
    assert.ok(['BUY', 'STRONG_BUY'].includes(r.summary.rating), r.summary.rating);
    assert.strictEqual(r.setup.side, 'BUY');
    assert.ok(r.setup.stopLoss < r.setup.entry);
    assert.ok(r.setup.targets[0] > r.setup.entry && r.setup.targets[1] > r.setup.targets[0] && r.setup.targets[2] > r.setup.targets[1]);
    assert.ok(r.pivots && r.pivots.r1 > r.pivots.s1);
    assert.ok(r.oscillators.items.length >= 5 && r.movingAverages.items.length >= 8);
    // The published setup passes the signal validator unchanged.
    signals.validateLevels({ side: 'BUY', entry: r.setup.entry, stopLoss: r.setup.stopLoss, targets: r.setup.targets });
  });

  await test('technicals: downtrend reads SELL with a short setup', async () => {
    const r = analyse(series(300, -0.5, 250), { precision: 2 });
    assert.ok(['SELL', 'STRONG_SELL'].includes(r.summary.rating), r.summary.rating);
    assert.strictEqual(r.setup.side, 'SELL');
    assert.ok(r.setup.stopLoss > r.setup.entry && r.setup.targets[0] < r.setup.entry);
    signals.validateLevels({ side: 'SELL', entry: r.setup.entry, stopLoss: r.setup.stopLoss, targets: r.setup.targets });
  });

  await test('signal levels must match the side', async () => {
    assert.throws(() => signals.validateLevels({ side: 'BUY', entry: 100, stopLoss: 101, targets: [105] }), /below the entry/);
    assert.throws(() => signals.validateLevels({ side: 'BUY', entry: 100, stopLoss: 95, targets: [99] }), /above the entry/);
    assert.throws(() => signals.validateLevels({ side: 'BUY', entry: 100, stopLoss: 95, targets: [110, 105] }), /T1 < T2/);
    assert.throws(() => signals.validateLevels({ side: 'SELL', entry: 100, stopLoss: 99, targets: [95] }), /above the entry/);
    assert.throws(() => signals.validateLevels({ side: 'BUY', entry: 100, stopLoss: 95, targets: [] }), /at least one target/);
    const ok = signals.validateLevels({ side: 'SELL', entry: '100', stopLoss: '104', targets: ['96', '92', ''] });
    assert.deepStrictEqual(ok, { entry: 100, stopLoss: 104, targets: [96, 92] });
    assert.strictEqual(signals.movePct({ side: 'SELL', entry: 100 }, 95), 5);
  });

  await test('tracker: targets, stop, expiry', async () => {
    const mk = (over) => ({ symbol: 'EURUSD', side: 'BUY', entry: 1.1, stopLoss: 1.09, targets: [1.11, 1.12, 1.13], targetsHit: 0, status: 'ACTIVE', expiresAt: null, async save() { this.saved = (this.saved || 0) + 1; }, ...over });
    const a = mk({});
    const b = mk({ symbol: 'GBPUSD', side: 'SELL', entry: 1.3, stopLoss: 1.31, targets: [1.29] });
    const c = mk({ symbol: 'USDJPY', expiresAt: new Date(Date.now() - 1000) });
    signalDocs.push(a, b, c);
    const px = { EURUSD: 1.115, GBPUSD: 1.312, USDJPY: 150 };
    await signals.trackSignals({ force: true, priceOf: (s) => px[s] });
    assert.strictEqual(a.targetsHit, 1);
    assert.strictEqual(a.status, 'ACTIVE');
    assert.strictEqual(b.status, 'SL_HIT');
    assert.strictEqual(c.status, 'EXPIRED');
    px.EURUSD = 1.135;
    await signals.trackSignals({ force: true, priceOf: (s) => px[s] });
    assert.strictEqual(a.targetsHit, 3);
    assert.strictEqual(a.status, 'TARGET_HIT');
    assert.strictEqual(a.closePrice, 1.135);
  });

  let failed = 0;
  for (const [st, name, e] of results) {
    console.log(`${st === 'ok' ? '✓' : '✗'} ${name}`);
    if (e) { failed += 1; console.log('   ', e && e.message); }
  }
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
