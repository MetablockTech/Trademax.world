/**
 * A trader with Binance connected could not pick it for a BTCUSD order.
 *
 * Run:  node tests/cryptoBrokerRouting.test.js
 *
 * No network, no database.
 *
 * `BROKER_ELIGIBLE_MARKETS` listed INDIAN and FOREX only, so a crypto order
 * asking for the broker was refused — and the order form, mirroring the same
 * set, did not even offer the destination. The platform lists BTCUSD and the
 * user has an exchange account linked; the one thing the omission achieved was
 * keeping the two apart.
 *
 * Everything downstream was already crypto-aware:
 *   • the descriptors declare `markets: ['CRYPTO']` (brokers/binance/index.js);
 *   • connectionForMarket resolves on `registry.get(code).markets.includes(market)`,
 *     with no market of its own;
 *   • brokerExecution counts CRYPTO among its NETTING_MARKETS and reads the
 *     crypto adapters' venue tag.
 *
 * The risk this file exists to hold down is the SPLIT RULE: the app's order
 * ticket decides what to offer (mobile/src/utils/brokerRouting.ts), the server
 * decides what it accepts, and a disagreement shows a route the API then
 * refuses. Both copies are read from their shipped source and compared.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { readMobile } = require('./helpers/mobileSource');

const SRC = path.join(__dirname, '../src');

const classifier = require('../src/services/marketClassifier.service');
const { MARKET } = require('../src/brokers/constants');

const classifierSrc = fs.readFileSync(path.join(SRC, 'services/marketClassifier.service.js'), 'utf8');
const appSrc = readMobile('utils/brokerRouting.ts');

/** The eligible set as a given file ships it. */
const eligibleFrom = (src, label) => {
  const m = /const BROKER_ELIGIBLE_MARKETS = new Set\(\[([^\]]*)\]\);/.exec(src);
  if (!m) throw new Error(`${label}: BROKER_ELIGIBLE_MARKETS moved`);
  return m[1]
    .split(',')
    .map((s) => s.trim().replace(/^MARKET\./, '').replace(/'/g, ''))
    .filter(Boolean)
    .sort();
};

/* ── Harness ─────────────────────────────────────────────────────────── */

let passed = 0;
let failed = 0;
const results = [];

// Awaits the body. A synchronous harness would let every async assertion
// below reject unheard and report the suite green — a test that cannot fail
// is worse than no test.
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

const BTCUSD = { symbol: 'BTCUSD', exchange: 'BINANCE', category: 'CRYPTO' };
const RELIANCE = { symbol: 'RELIANCE', exchange: 'NSE', category: 'STOCK' };
const AAPL = { symbol: 'AAPL', exchange: 'NASDAQ', category: 'STOCK' };

const route = (instrument, destination) => classifier.resolveExecutionPath({
  instrument,
  userId: 'u1',
  destination,
});

const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8');

(async () => {
  /* ══ The two copies agree ════════════════════════════════════════════ */

  await test('the app offers exactly what the server accepts', () => {
    // The whole point. If these drift, the ticket shows a destination the API
    // refuses — or hides one it would have taken.
    assert.deepStrictEqual(
      eligibleFrom(appSrc, 'mobile brokerRouting.ts'),
      eligibleFrom(classifierSrc, 'marketClassifier'),
    );
  });

  await test('and crypto is in it', () => {
    assert.ok(eligibleFrom(classifierSrc, 'marketClassifier').includes('CRYPTO'));
  });

  /* ══ Routing ═════════════════════════════════════════════════════════ */

  await test('a crypto order that asks for BROKER is no longer refused on the market', async () => {
    // No connection exists for this made-up user, so the outcome is
    // NO_BROKER_CONNECTED — the point is that it is no longer
    // MARKET_NOT_SUPPORTED, which is what the market gate used to return.
    const r = await route(BTCUSD, 'BROKER');
    assert.strictEqual(r.requested, true);
    assert.notStrictEqual(
      r.unavailableReason,
      classifier.UNAVAILABLE.MARKET_NOT_SUPPORTED,
      'crypto is still being refused on the market',
    );
  });

  await test('a market with no broker model at all is still refused on the market', async () => {
    // The set is a whitelist, not a formality — a US stock has no per-user
    // broker here and must still be refused rather than silently downgraded.
    const r = await route(AAPL, 'BROKER');
    assert.strictEqual(r.unavailableReason, classifier.UNAVAILABLE.MARKET_NOT_SUPPORTED);
  });

  await test('crypto WITHOUT a destination still goes to the platform', async () => {
    // The safe default is untouched: connecting an exchange is not standing
    // consent to send every crypto order to a real, funded account.
    const r = await route(BTCUSD, undefined);
    assert.strictEqual(r.path, 'INTERNAL');
    assert.strictEqual(r.requested, false);
  });

  await test('crypto asking for PLATFORM still goes to the platform', async () => {
    const r = await route(BTCUSD, 'PLATFORM');
    assert.strictEqual(r.path, 'INTERNAL');
    assert.strictEqual(r.requested, false);
  });

  await test('Indian routing is unchanged', async () => {
    const r = await route(RELIANCE, 'BROKER');
    assert.notStrictEqual(r.unavailableReason, classifier.UNAVAILABLE.MARKET_NOT_SUPPORTED);
  });

  await test('forex routing is unchanged', async () => {
    const r = await route({ symbol: 'EURUSD', exchange: 'FX', category: 'FOREX' }, 'BROKER');
    assert.notStrictEqual(r.unavailableReason, classifier.UNAVAILABLE.MARKET_NOT_SUPPORTED);
  });

  /* ══ Classification is untouched ═════════════════════════════════════ */

  await test('BTCUSD still classifies as CRYPTO', () => {
    assert.strictEqual(classifier.classifyMarket(BTCUSD), MARKET.CRYPTO);
  });

  await test('an Indian exchange still wins over the category', () => {
    assert.strictEqual(classifier.classifyMarket(RELIANCE), MARKET.INDIAN);
  });

  /* ══ Downstream really is crypto-aware ═══════════════════════════════ */

  await test('a crypto broker declares the market the lookup resolves on', () => {
    assert.ok(read('brokers/binance/index.js').includes('markets: [MARKET.CRYPTO]'));
  });

  await test('the connection lookup has no market of its own', () => {
    // It filters on the descriptor, so a new market needs no change here.
    assert.ok(
      read('services/broker/brokerConnection.service.js')
        .includes('registry.get(code).markets.includes(market)'),
    );
  });

  await test('broker execution already counts crypto as a netting market', () => {
    assert.ok(
      read('services/brokerExecution.service.js')
        .includes('const NETTING_MARKETS = new Set([MARKET.INDIAN, MARKET.CRYPTO]);'),
    );
  });

  /* ══ Teeth ═══════════════════════════════════════════════════════════ */

  await test('FAILS against the old set — proving this test has teeth', () => {
    const OLD = new Set(['INDIAN', 'FOREX']);
    assert.strictEqual(OLD.has('CRYPTO'), false, 'the old set excluded crypto');
    assert.ok(eligibleFrom(classifierSrc, 'marketClassifier').includes('CRYPTO'));
    assert.ok(eligibleFrom(appSrc, 'mobile brokerRouting.ts').includes('CRYPTO'));
  });

  await test('the harness itself can fail', () => {
    // Guards the async fix above: if `test` stopped awaiting, a rejected
    // body would be counted as a pass and this file would go green while
    // asserting nothing.
    const before = failed;
    return test('(self-check, expected to fail)', async () => {
      throw new Error('deliberate');
    }).then(() => {
      assert.strictEqual(failed, before + 1, 'an async failure was not counted');
      // Undo the bookkeeping of the self-check so the report reads true.
      failed -= 1;
      results.pop();
    });
  });

  /* ══ Report ══════════════════════════════════════════════════════════ */

  console.log(results.join('\n'));
  console.log(`\n${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
