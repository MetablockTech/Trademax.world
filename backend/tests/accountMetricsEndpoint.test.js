/**
 * A trader could not read the numbers their own account is judged on.
 *
 * Run:  node tests/accountMetricsEndpoint.test.js
 *
 * No network, no database.
 *
 * riskService.calculateAccountMetrics is the engine's own equity / used
 * margin / free margin / floating P&L / margin level. It decides margin calls
 * and stop-outs. Until now the ONLY route to it was
 * GET /api/admin/accounts/:accountId/metrics — admin-only.
 *
 * So the web client computed its own. Trade.jsx:1471-1510 has one formula,
 * Wallet.jsx has another, useAccountMetrics.js a third, and the three
 * disagree about the margin-level denominator. That is not untidiness: a
 * client that computes its own margin level can show a trader a number the
 * engine does not agree with, right up until a stop-out they were not
 * expecting. A mobile app built from that client would inherit the drift.
 *
 * GET /api/trading/account-metrics is the trader-facing route. One endpoint,
 * one answer.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '../src');
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8');

/* ── Harness ─────────────────────────────────────────────────────────── */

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

/* ── The controller, with its dependencies stubbed ────────────────────
 * The handler is lifted from the shipped module with the models and the
 * risk engine replaced, so what runs below is the code that ships.
 */
const stub = (relPath, exports) => {
  const full = require.resolve(path.join(SRC, relPath));
  require.cache[full] = { id: full, filename: full, loaded: true, exports };
};

let accountsFound = [];
let metricsCalls = [];

stub('models/TradingAccount', {
  findOne: async (filter) => {
    accountsFound.push(filter);
    return accountsFound.stubResult === undefined ? null : accountsFound.stubResult;
  },
});

stub('services/riskService', {
  calculateAccountMetrics: async (userId, accountId, baseCurrency) => {
    metricsCalls.push({ userId, accountId: String(accountId), baseCurrency });
    return {
      balance: '1000.00',
      equity: '1100.00',
      usedMargin: '200.00',
      freeMargin: '900.00',
      unrealizedPnl: '100.00',
      marginLevel: '550',
      // The engine also returns these two. The endpoint must NOT pass them on.
      positions: [{ _id: 'p1' }, { _id: 'p2' }],
      marks: { p1: '123.45' },
    };
  },
});

const controller = require(path.join(SRC, 'controllers/orderController'));

/** Run the handler and capture what it sent. */
const call = async (query, account) => {
  accountsFound = [];
  accountsFound.stubResult = account;
  metricsCalls = [];

  let sent = null;
  let thrown = null;
  const req = { query, userId: 'u1' };
  const res = {
    status() { return this; },
    json(body) { sent = body; return this; },
  };
  try {
    await controller.accountMetrics(req, res, (e) => { thrown = e; });
  } catch (e) {
    thrown = e;
  }
  // asyncHandler forwards to next(); either path lands here.
  return { sent, thrown, found: accountsFound, metrics: metricsCalls };
};

const ACCOUNT = { _id: 'acc1', userId: 'u1', baseCurrency: 'usd' };

(async () => {
  /* ══ It answers ════════════════════════════════════════════════════ */

  await test('returns the engine figures for the caller account', async () => {
    const { sent } = await call({ accountId: 'acc1' }, ACCOUNT);
    const d = sent.data || sent;
    assert.strictEqual(d.equity, '1100.00');
    assert.strictEqual(d.usedMargin, '200.00');
    assert.strictEqual(d.freeMargin, '900.00');
    assert.strictEqual(d.unrealizedPnl, '100.00');
    assert.strictEqual(d.marginLevel, '550');
    assert.strictEqual(d.balance, '1000.00');
  });

  await test('passes the account base currency to the engine', async () => {
    const { metrics } = await call({ accountId: 'acc1' }, ACCOUNT);
    assert.deepStrictEqual(metrics, [{ userId: 'u1', accountId: 'acc1', baseCurrency: 'usd' }]);
  });

  await test('reports the currency upper-cased', async () => {
    const { sent } = await call({ accountId: 'acc1' }, ACCOUNT);
    assert.strictEqual((sent.data || sent).currency, 'USD');
  });

  await test('stamps when the figures were true', async () => {
    // Figures fetched seconds apart produce a margin level that never
    // existed. The caller needs to know which moment this is.
    const { sent } = await call({ accountId: 'acc1' }, ACCOUNT);
    const d = sent.data || sent;
    assert.ok(d.asOf, 'no asOf');
    assert.ok(!Number.isNaN(Date.parse(d.asOf)), `asOf is not a date: ${d.asOf}`);
  });

  /* ══ What it must NOT do ═══════════════════════════════════════════ */

  await test('does not return the position rows', async () => {
    // They have their own endpoint. Returning them here too would be the
    // same rows from a second moment — which is how two panels on one
    // screen start disagreeing.
    const { sent } = await call({ accountId: 'acc1' }, ACCOUNT);
    const d = sent.data || sent;
    assert.strictEqual(d.positions, undefined);
    assert.strictEqual(d.marks, undefined);
  });

  await test('refuses another user account', async () => {
    // The admin route derives the owner FROM the account, which is right
    // for an admin and an enumeration hole here.
    const { thrown } = await call({ accountId: 'someone-else' }, null);
    assert.ok(thrown, 'it answered for an account the caller does not own');
    assert.strictEqual(thrown.statusCode || thrown.status, 404);
  });

  await test('scopes the lookup by BOTH id and caller', async () => {
    const { found } = await call({ accountId: 'acc1' }, ACCOUNT);
    assert.deepStrictEqual(found[0], { _id: 'acc1', userId: 'u1' });
  });

  await test('requires an accountId', async () => {
    const { thrown } = await call({}, ACCOUNT);
    assert.ok(thrown);
    assert.strictEqual(thrown.statusCode || thrown.status, 400);
  });

  await test('never runs the engine when the account is not the caller', async () => {
    const { metrics } = await call({ accountId: 'x' }, null);
    assert.deepStrictEqual(metrics, [], 'the engine ran for a foreign account');
  });

  /* ══ Wiring ════════════════════════════════════════════════════════ */

  await test('the route is mounted and authenticated', () => {
    const routes = read('routes/trading.js');
    assert.ok(routes.includes("router.get('/account-metrics', c.accountMetrics);"));
    // router.use(authenticate) covers the whole file — confirm it is there
    // and that it comes BEFORE this route.
    const authAt = routes.indexOf('router.use(authenticate)');
    const routeAt = routes.indexOf("router.get('/account-metrics'");
    assert.ok(authAt > -1, 'the file is not authenticated');
    assert.ok(authAt < routeAt, 'the route is declared before authenticate');
  });

  await test('it is exported', () => {
    assert.strictEqual(typeof controller.accountMetrics, 'function');
  });

  await test('the engine still returns the six figures this reads', () => {
    // If riskService changes its return shape, this endpoint goes quiet
    // rather than loud — so pin it.
    const risk = read('services/riskService.js');
    assert.ok(risk.includes(
      'return { balance, equity, usedMargin, freeMargin, unrealizedPnl, marginLevel, positions, marks };',
    ));
  });

  await test('the admin route is untouched', () => {
    // Widening it would have been the other option, and would have given
    // an admin route two audiences.
    const admin = read('routes/admin.js');
    assert.ok(admin.includes("'/accounts/:accountId/metrics'"));
  });

  /* ══ Teeth ═════════════════════════════════════════════════════════ */

  await test('FAILS against the old code — proving this test has teeth', () => {
    // Before this, /api/trading carried no metrics route at all, which is
    // why the client had three formulas.
    const routes = read('routes/trading.js');
    const hadIt = routes.split('\n').some((l) => l.includes('account-metrics'));
    assert.strictEqual(hadIt, true, 'the route is missing — the old state');
  });

  console.log(results.join('\n'));
  console.log(`\n${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
