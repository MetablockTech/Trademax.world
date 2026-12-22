/**
 * A broker order from a DEMO account: allowed now — and it still moves no
 * platform money.
 *
 * Run:  node tests/brokerOnDemo.test.js
 *
 * The owner's rule (2026-09-28): whatever platform account is selected, an
 * order the trader sends to their OWN broker is neither blocked by it nor
 * tied to it. The server used to refuse it on a DEMO/VIRTUAL account with
 * BROKER_NOT_ALLOWED_ON_DEMO.
 *
 * What must NOT change is the money: the demo balance never funds a broker
 * order. So the scenario is REPLAYED through the shipped code — the
 * controller's execution-path fork, lifted verbatim from orderController.js,
 * handing off to the real brokerExecution.placeOrder — with only the database
 * and the broker's wire stubbed, and the demo account's numbers are compared
 * before and after.
 *
 * No network, no database.
 */

process.env.NODE_ENV = 'test';
process.env.BROKER_ENCRYPTION_KEY = process.env.BROKER_ENCRYPTION_KEY || 'a'.repeat(64);
process.env.BROKER_SYNC_ENABLED = 'false';
process.env.BROKER_LOG_PERSIST = 'false';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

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

const SRC = path.join(__dirname, '../src');
const controllerSrc = fs.readFileSync(path.join(SRC, 'controllers/orderController.js'), 'utf8');

/** Source with comment lines removed, so a check cannot pass on prose alone. */
const code = (src) => src
  .split('\n')
  .filter((l) => { const t = l.trim(); return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*'); })
  .join('\n');

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

/** The text between two markers of the shipped controller, or a loud failure. */
function slice(startMarker, endMarker) {
  const start = controllerSrc.indexOf(startMarker);
  const end = controllerSrc.indexOf(endMarker, start + 1);
  if (start < 0 || end < 0) throw new Error(`orderController moved: ${startMarker.trim()}`);
  return controllerSrc.slice(start, end);
}

// ── Stubs for what brokerExecution reaches the database / the wire with ──
// Installed in require.cache BEFORE brokerExecution is first loaded, so the
// real module binds to them. Everything else it requires is the real thing.
const log = { orders: [], wire: [], positionWrites: 0, accountWrites: 0 };

function stub(rel, exports) {
  const file = require.resolve(path.join(SRC, rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}

class FakeOrder {
  constructor(doc) { Object.assign(this, doc); this._id = `ord-${log.orders.length + 1}`; }
  async save() { return this; }
  toObject() { return { ...this }; }
}

stub('models/Order', {
  findOne: async () => null,
  create: async (doc) => { const o = new FakeOrder(doc); log.orders.push(o); return o; },
});
// Loaded only to catch a write: brokerExecution must never reach either.
stub('models/Position', {
  create: async () => { log.positionWrites++; },
  updateOne: async () => { log.positionWrites++; },
});
stub('models/TradingAccount', {
  findOne: () => ({ select: () => ({ lean: async () => null }) }),
  updateOne: async () => { log.accountWrites++; },
  findByIdAndUpdate: async () => { log.accountWrites++; },
});
stub('services/broker/brokerConnection.service', {
  resolveForRequest: async (userId, broker) => ({ broker, status: 'ACTIVE' }),
});
stub('services/broker/idempotency.service', { generateClientOrderId: () => 'PX-20260928-DEMO0001' });
stub('services/broker/brokerAudit.service', {
  STAGE: { REQUEST: 'REQUEST', RESPONSE: 'RESPONSE' }, log: () => {}, recordError: () => {},
});
stub('services/broker/cache', { invalidateUser: async () => {} });
stub('brokers/BrokerRouter', {
  commands: {
    placeOrder: async (ctx, params) => {
      log.wire.push({ ctx, params });
      return { orderId: 'BN-778899', status: 'FILLED', averagePrice: 84650.5 };
    },
  },
  queries: { orders: async () => [] },
});
stub('brokers/registry', {
  get: (codeName) => ({ code: codeName, name: 'Binance', markets: ['CRYPTO'], capabilities: { protectiveStops: false } }),
});
stub('services/marketClassifier.service', {
  classifyMarket: () => 'CRYPTO',
  resolveExecutionPath: async ({ destination }) => (String(destination) === 'BROKER'
    ? { path: 'BROKER', broker: 'BINANCE', market: 'CRYPTO', requested: true }
    : { path: 'INTERNAL', market: 'CRYPTO', requested: false }),
  UNAVAILABLE: { MARKET_NOT_SUPPORTED: 'MARKET_NOT_SUPPORTED' },
});
stub('websocket/server', { notifyUser: () => {} });

const { AppError } = require('../src/utils/errors');
const orderRouter = require('../src/services/orderRouter.service');

/** `require` as the controller file sees it. */
const controllerRequire = (p) => require(path.resolve(SRC, 'controllers', p));

/** The controller's own demo predicate, lifted. */
const isDemo = (() => {
  const m = /const DEMO_ACCOUNT_TYPES = [^\n]+\nconst _isDemoAccount = [^\n]+/.exec(controllerSrc);
  if (!m) throw new Error('_isDemoAccount moved');
  const { ACCOUNT_TYPES } = require('../src/config/constants');
  return new Function('ACCOUNT_TYPES', `${m[0]}\nreturn _isDemoAccount;`)(ACCOUNT_TYPES);
})();

// ── The controller's execution-path fork, lifted verbatim ──────────────
// `_isDemoAccount` is handed in even though the fork no longer reads it: run
// against the previous controller, this same replay throws the real
// BROKER_NOT_ALLOWED_ON_DEMO rather than a ReferenceError, which is what
// makes the before/after comparison honest.
const forkSrc = slice(
  '  // ─── Execution-path fork',
  '  // ─── Market-session gate',
);
const fork = new AsyncFunction(
  'req', 'res', 'account', 'instrument', 'side', 'quantity',
  'AppError', '_assertBrokerModuleEnabled', '_hasBrokerAccess', 'BROKER_ACCESS_DENIED_MSG',
  'orderRouter', 'require', '_isDemoAccount',
  `${forkSrc}\n  return 'FELL_THROUGH_TO_PLATFORM';`,
);

const account = (accountType, over = {}) => ({
  _id: `acc-${accountType.toLowerCase()}`,
  userId: 'u1',
  accountType,
  isActive: true,
  isTradingEnabled: true,
  status: 'ACTIVE',
  planSuspendedAt: null,
  balance: '10000.00',
  equity: '10000.00',
  usedMargin: '0.00',
  freeMargin: '10000.00',
  ...over,
});

const BTCUSD = {
  _id: 'inst-btc', symbol: 'BTCUSD', exchange: 'BINANCE', category: 'CRYPTO',
  segment: null, isActive: true, tradingEnabled: true,
};

const response = () => ({
  statusCode: 0,
  body: null,
  status(c) { this.statusCode = c; return this; },
  json(b) { this.body = b; return this; },
});

async function placeFrom(acc, { destination = 'BROKER', access = true } = {}) {
  const req = {
    userId: 'u1',
    user: {},
    id: 'req-1',
    body: {
      accountId: acc._id, symbol: 'BTCUSD', side: 'BUY', orderMode: 'MARKET',
      quantity: '0.01', leverage: 100, idempotencyKey: `k-${Math.random()}`,
      ...(destination ? { destination } : {}),
      ...(destination === 'BROKER' ? { broker: 'BINANCE' } : {}),
    },
  };
  const res = response();
  const out = await fork(
    req, res, acc, BTCUSD, 'BUY', '0.01',
    AppError, () => {}, async () => access, 'The Broker Terminal is not enabled for your account.',
    orderRouter, controllerRequire, isDemo,
  );
  return { out, res };
}

const money = (a) => ({ balance: a.balance, equity: a.equity, usedMargin: a.usedMargin, freeMargin: a.freeMargin });

(async () => {
  // ══ 1. The refusal is gone ══════════════════════════════════════════
  section('the demo refusal');

  await test('the controller no longer throws BROKER_NOT_ALLOWED_ON_DEMO', () => {
    assert.ok(!code(controllerSrc).includes("'BROKER_NOT_ALLOWED_ON_DEMO'"));
  });

  // ══ 2. The scenario, replayed ═══════════════════════════════════════
  section('a DEMO account sends BUY 0.01 BTCUSD to its Binance account');

  const demo = account('DEMO');
  const before = money(demo);
  const ordersBefore = log.orders.length;
  const wireBefore = log.wire.length;
  let placed = null;

  await test('it reaches the broker instead of being refused', async () => {
    placed = await placeFrom(demo);
    assert.strictEqual(placed.res.statusCode, 202, `status ${placed.res.statusCode}`);
    assert.strictEqual(log.wire.length, wireBefore + 1, 'nothing went out on the wire');
    const sent = log.wire[log.wire.length - 1].params;
    assert.strictEqual(sent.symbol, 'BTCUSD');
    assert.strictEqual(sent.side, 'BUY');
    assert.strictEqual(sent.qty, 0.01);
  });

  await test('the demo balance, equity, used and free margin are identical after', () => {
    // before: 10000.00 / 10000.00 / 0.00 / 10000.00 — and after, the same.
    assert.deepStrictEqual(money(demo), before);
    assert.deepStrictEqual(money(demo), {
      balance: '10000.00', equity: '10000.00', usedMargin: '0.00', freeMargin: '10000.00',
    });
  });

  await test('no platform position and no account write', () => {
    assert.strictEqual(log.positionWrites, 0);
    assert.strictEqual(log.accountWrites, 0);
  });

  await test('the Order records zero locked margin, the broker, and the account only as a label', () => {
    assert.strictEqual(log.orders.length, ordersBefore + 1);
    const o = log.orders[log.orders.length - 1];
    assert.strictEqual(o.lockedMargin, '0');
    assert.strictEqual(o.broker, 'BINANCE');
    assert.strictEqual(String(o.accountId), 'acc-demo');
    assert.strictEqual(o.leverage, 1, 'the platform leverage must not be applied to a broker order');
    assert.strictEqual(o.brokerOrderId, 'BN-778899');
  });

  // ══ 3. What did NOT change ══════════════════════════════════════════
  section('what still holds');

  await test('a live account routes exactly the same way', async () => {
    const live = account('STANDARD');
    const liveBefore = money(live);
    const { res } = await placeFrom(live);
    assert.strictEqual(res.statusCode, 202);
    assert.deepStrictEqual(money(live), liveBefore);
  });

  await test('with no destination a demo order stays on the platform', async () => {
    // Connecting a broker is not consent to route every order to it.
    const wire = log.wire.length;
    const { out } = await placeFrom(account('DEMO'), { destination: null });
    assert.strictEqual(out, 'FELL_THROUGH_TO_PLATFORM');
    assert.strictEqual(log.wire.length, wire);
  });

  await test('the Broker Terminal access gate still refuses, on demo too', async () => {
    const wire = log.wire.length;
    let thrown = null;
    try { await placeFrom(account('DEMO'), { access: false }); } catch (e) { thrown = e; }
    assert.ok(thrown, 'expected BROKER_ACCESS_DENIED');
    assert.strictEqual(thrown.code, 'BROKER_ACCESS_DENIED');
    assert.strictEqual(log.wire.length, wire);
  });

  await test("an admin's block on the account still applies to the broker leg", async () => {
    // assertMayTrade is unchanged: blocked / stopped-out / plan-suspended
    // accounts are compliance decisions, not the account's TYPE.
    const wire = log.wire.length;
    let thrown = null;
    try { await placeFrom(account('DEMO', { status: 'BLOCKED' })); } catch (e) { thrown = e; }
    assert.ok(thrown, 'expected ACCOUNT_BLOCKED');
    assert.strictEqual(thrown.code, 'ACCOUNT_BLOCKED');
    assert.strictEqual(log.wire.length, wire);
  });

  // ══ 4. Which positions a view lists ═════════════════════════════════
  section('listPositions — broker rows on a demo account');

  const scopeSrc = slice('  let brokerPositions = [];', '  sendSuccess(res, [...positions, ...brokerPositions]);');
  const scope = new AsyncFunction(
    'req', '_brokerModuleEnabled', 'TradingAccount', '_isDemoAccount', '_hasBrokerAccess', 'require',
    `${scopeSrc}\n  return brokerPositions;`,
  );

  const ROW = { _id: 'broker:BINANCE:CRYPTO:BTCUSD', isBroker: true };
  const ACCOUNTS = { 'acc-demo': { accountType: 'DEMO' }, 'acc-live': { accountType: 'STANDARD' } };
  const TradingAccountStub = {
    findOne: (q) => ({ select: () => ({ lean: async () => ACCOUNTS[q._id] || null }) }),
  };
  const scopeRequire = (p) => (String(p).endsWith('unifiedPortfolio.service')
    ? { brokerPositions: async () => [ROW] }
    : controllerRequire(p));

  const listed = async ({ includeBroker, accountId, access = true, moduleOn = true }) => (await scope(
    { userId: 'u1', query: { ...(includeBroker ? { includeBroker } : {}), ...(accountId ? { accountId } : {}) } },
    () => moduleOn, TradingAccountStub, isDemo, async () => access, scopeRequire,
  )).length;

  const cases = [
    // [includeBroker, accountId, access, module, rows, why]
    ['any', 'acc-demo', true, true, 1, 'the app asks for any account: a demo account sees its broker rows'],
    ['true', 'acc-demo', true, true, 0, 'the web asks with true: a demo account still sees none'],
    ['true', 'acc-live', true, true, 1, 'a live account with true is unchanged'],
    ['any', 'acc-live', true, true, 1, 'a live account with any'],
    ['any', 'acc-demo', false, true, 0, 'no Broker Terminal access: none, even with any'],
    ['any', 'acc-demo', true, false, 0, 'module switched off: none'],
    [undefined, 'acc-live', true, true, 0, 'not asked: none'],
    ['true', 'acc-unknown', true, true, 0, 'true with an unknown account fails closed'],
    ['any', 'acc-unknown', true, true, 1, 'any: the rows are the caller\'s own, fetched by userId'],
  ];
  for (const [includeBroker, accountId, access, moduleOn, rows, why] of cases) {
    await test(why, async () => {
      assert.strictEqual(await listed({ includeBroker, accountId, access, moduleOn }), rows);
    });
  }

  // ══ Report ═════════════════════════════════════════════════════════
  console.log(results.join('\n'));
  console.log(`\n${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
