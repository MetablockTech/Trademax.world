/**
 * A spot broker's "open positions" is an empty list on the screens — not a 501.
 *
 * Run:  node tests/brokerSpotPositions.test.js   (no database, no network)
 *
 * Binance (and every crypto spot venue) declares no positions capability: the
 * account holds coins, which are holdings. The web Broker Terminal's Orders tab
 * asks for positions on every load, so each load answered
 * `BINANCE does not support "positions"` with a 501. The read endpoint now
 * says "nothing open"; the close paths keep the clear refusal.
 */
const assert = require('assert');

const registry = require('../src/brokers/registry');
registry.register(require('../src/brokers/binance'));
registry.register(require('../src/brokers/dhan'));
const router = require('../src/brokers/BrokerRouter');
const portfolio = require('../src/services/broker/brokerPortfolio.service');

const results = [];
let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; results.push(`  ✓ ${name}`); }
  catch (err) { failed++; results.push(`  ✗ ${name}\n      ${err.message.split('\n')[0]}`); }
}

const realResolve = router.resolve;
const realPositions = router.queries.positions;
const connectedTo = (broker) => { router.resolve = async () => ({ broker, status: 'ACTIVE' }); };
let brokerAsked = 0;
router.queries.positions = async (ctx, opts) => { brokerAsked++; return realPositions(ctx, opts); };

(async () => {
  await test('the screens get an empty list for Binance, and Binance is never asked', async () => {
    connectedTo('BINANCE');
    brokerAsked = 0;
    const out = await portfolio.positions({ userId: 'u1', unsupportedAsEmpty: true, force: true });
    assert.deepStrictEqual(out, { broker: 'BINANCE', positions: [] });
    assert.strictEqual(brokerAsked, 0);
  });

  await test('without the flag (the close paths) Binance still refuses clearly', async () => {
    connectedTo('BINANCE');
    await assert.rejects(
      () => portfolio.positions({ userId: 'u1', force: true }),
      (e) => e.code === 'UNSUPPORTED_OPERATION' && e.details && e.details.operation === 'positions',
    );
  });

  await test('a broker that has positions is still asked, flag or not', async () => {
    connectedTo('DHAN');
    const rows = [{ symbol: 'RELIANCE', qty: 5 }];
    router.queries.positions = async () => { brokerAsked++; return rows; };
    brokerAsked = 0;
    const out = await portfolio.positions({ userId: 'u2', unsupportedAsEmpty: true, force: true });
    assert.deepStrictEqual(out.positions, rows);
    assert.strictEqual(brokerAsked, 1);
  });

  router.resolve = realResolve;
  router.queries.positions = realPositions;
  console.log(results.join('\n'));
  console.log(`\n  ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
