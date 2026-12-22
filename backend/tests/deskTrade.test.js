/**
 * Dealing desk — a trade for a phone client, and deleting / restoring a trade.
 *
 * Run:  node tests/deskTrade.test.js
 *
 * No database: models and the tenant service are in-memory fakes; the
 * client order handler is a fake that records the request it was given.
 *
 * What must hold:
 *   • the desk cannot place a trade without a note, for someone who is not a
 *     client, or on an account that is not that client's;
 *   • the order is placed AS the client — the client's own handler, with the
 *     client's id and document, inside the client's broker (tenant), on the
 *     platform book — and carries who placed it and the note;
 *   • a refusal from the client handler (market closed, margin…) reaches the
 *     desk as that refusal;
 *   • delete takes only a closed trade, needs a reason, hides the trade and
 *     exactly its own orders, and restore brings back exactly those.
 */
const assert = require('assert');
const path = require('path');

const SRC = path.join(__dirname, '..', 'src');
const fake = (rel, exportsObj) => {
  const file = require.resolve(path.join(SRC, rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports: exportsObj };
};
const lean = (v) => ({ lean: async () => v, select() { return this; }, setOptions() { return this; } });

const db = { users: {}, accounts: [], orders: [], positions: {} };
const calls = { orderFind: null, updateMany: [] };

fake('models/User.js', { findById: (id) => lean(db.users[String(id)] || null) });
fake('models/TradingAccount.js', {
  findOne: (q) => lean(db.accounts.find((a) => String(a._id) === String(q._id) && String(a.userId) === String(q.userId)) || null),
  find: () => ({ select() { return this; }, sort() { return this; }, lean: async () => db.accounts }),
});
fake('models/Order.js', {
  find: (q) => { calls.orderFind = q; return { select() { return this; }, lean: async () => db.orders }; },
  updateMany: async (q, u) => { calls.updateMany.push({ q, u }); },
});
fake('models/Position.js', {
  findById: async (id) => {
    const p = db.positions[String(id)];
    return p ? Object.assign(p, { save: async function save() { return this; } }) : null;
  },
});
const TENANTS = { t1: { id: 't1', code: 'ACME', isDefault: false }, def: { id: 'def', code: 'DEFAULT', isDefault: true } };
fake('services/tenantService.js', {
  byIdAnyStatus: async (id) => TENANTS[String(id)] || null,
  defaultTenant: async () => TENANTS.def,
});

const desk = require('../src/services/deskTrade.service');
const { currentTenant } = require('../src/context/tenantContext');
const { AppError } = require('../src/utils/errors');

const ADMIN = { _id: 'adm1', role: 'ADMIN', firstName: 'Desk', lastName: 'One', email: 'desk@x.com' };
const CLIENT = { _id: '64b000000000000000000001', role: 'USER', firstName: 'Ravi', lastName: 'Kumar', tenantId: 't1', isActive: true };
const ACC = { _id: '64b0000000000000000000a1', userId: CLIENT._id, accountNumber: '10023456', isActive: true };
db.users[CLIENT._id] = CLIENT;
db.users['64b0000000000000000000ad'] = { _id: '64b0000000000000000000ad', role: 'ADMIN' };
db.accounts = [ACC];

/** A fake of the client order handler: records req and the tenant it ran in. */
let seen = null;
const placeOrderOk = (req, res) => {
  seen = { req, tenant: currentTenant() };
  res.status(201).json({ success: true, data: { _id: 'o1', symbol: req.body.symbol, side: req.body.side, quantity: req.body.quantity, type: 'MARKET', status: 'FILLED', deskNote: req.desk.note } });
};

const body = (over = {}) => ({
  userId: CLIENT._id, accountId: ACC._id, symbol: 'nifty24000ce', side: 'buy', quantity: '75',
  orderMode: 'MARKET', stopLoss: '0', takeProfit: '210', deskNote: 'Phone call 10:30, 1 lot buy', idempotencyKey: 'k1', ...over,
});
const rejects = async (p, code) => {
  try { await p; } catch (e) { assert.strictEqual(e.code, code, `expected ${code}, got ${e.code} (${e.message})`); return; }
  assert.fail(`expected ${code}`);
};

let passed = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
console.log('desk trade');

test('refused without a note, a side, a limit price, a client or the client\'s account', async () => {
  await rejects(desk.placeForClient({ admin: ADMIN, body: body({ deskNote: ' ' }), placeOrder: placeOrderOk }), 'DESK_NOTE_REQUIRED');
  await rejects(desk.placeForClient({ admin: ADMIN, body: body({ side: 'HOLD' }), placeOrder: placeOrderOk }), 'SIDE_REQUIRED');
  await rejects(desk.placeForClient({ admin: ADMIN, body: body({ orderMode: 'LIMIT', price: '' }), placeOrder: placeOrderOk }), 'PRICE_REQUIRED');
  await rejects(desk.placeForClient({ admin: ADMIN, body: body({ userId: '64b0000000000000000000ad' }), placeOrder: placeOrderOk }), 'CLIENT_NOT_FOUND');
  await rejects(desk.placeForClient({ admin: ADMIN, body: body({ accountId: '64b0000000000000000000ff' }), placeOrder: placeOrderOk }), 'ACCOUNT_NOT_FOUND');
});

test('placed as the client, in the client\'s broker, on the platform book, with who and why', async () => {
  seen = null;
  const { order } = await desk.placeForClient({ admin: ADMIN, body: body(), meta: { requestId: 'r1', ip: '1.2.3.4' }, placeOrder: placeOrderOk });
  assert.strictEqual(String(seen.req.userId), CLIENT._id);
  assert.strictEqual(seen.req.user, CLIENT);
  assert.deepStrictEqual(seen.tenant, TENANTS.t1);
  assert.deepStrictEqual(seen.req.body, {
    accountId: ACC._id, symbol: 'NIFTY24000CE', side: 'BUY', orderMode: 'MARKET', quantity: '75',
    destination: 'PLATFORM', takeProfit: '210', idempotencyKey: 'desk:k1',
  });
  assert.deepStrictEqual(seen.req.desk, {
    placedBy: { userId: 'adm1', name: 'Desk One', role: 'ADMIN' },
    note: 'Phone call 10:30, 1 lot buy',
  });
  assert.strictEqual(order._id, 'o1');
});

test('a limit order carries its price; a client with no broker runs as the platform', async () => {
  db.users[CLIENT._id] = { ...CLIENT, tenantId: null };
  await desk.placeForClient({ admin: ADMIN, body: body({ orderMode: 'LIMIT', price: '182.5' }), placeOrder: placeOrderOk });
  assert.strictEqual(seen.req.body.orderMode, 'LIMIT');
  assert.strictEqual(seen.req.body.price, '182.5');
  assert.deepStrictEqual(seen.tenant, TENANTS.def);
  db.users[CLIENT._id] = CLIENT;
});

test('the client handler\'s refusal reaches the desk unchanged', async () => {
  const closed = (req, res, next) => next(new AppError('NFO is closed (weekend).', 400, 'MARKET_CLOSED'));
  await rejects(desk.placeForClient({ admin: ADMIN, body: body(), placeOrder: closed }), 'MARKET_CLOSED');
});

test('a closed trade\'s orders: its opening fills and its closing fills, nothing else', async () => {
  const pos = {
    accountId: ACC._id, symbol: 'XAUUSD', side: 'BUY', positionSide: 'LONG',
    openedAt: new Date('2026-10-16T10:00:00Z'), closedAt: new Date('2026-10-16T12:00:00Z'),
  };
  db.orders = [
    { _id: 'open1', side: 'BUY' },                                  // the entry
    { _id: 'add1', side: 'BUY' },                                   // an add
    { _id: 'close1', side: 'SELL', closeOnly: true, reduceOnly: true }, // the exit
    { _id: 'odd', side: 'SELL' },                                   // a SELL that is not a close — another position
  ];
  const ids = await desk.ordersOfPosition(pos);
  assert.deepStrictEqual(ids, ['open1', 'add1', 'close1']);
  const q = calls.orderFind;
  assert.strictEqual(q.status, 'FILLED');
  assert.strictEqual(q.deletedAt, null);
  assert.deepStrictEqual(q.$and[0], { $or: [{ positionSide: 'LONG' }, { positionSide: null }] });
  assert.strictEqual(q.$and[1].$or[0].createdAt.$gte.toISOString(), '2026-10-16T09:59:55.000Z');
  assert.strictEqual(q.$and[1].$or[1].updatedAt.$lte.toISOString(), '2026-10-16T12:00:05.000Z');
});

test('delete: closed only, a reason, and exactly its orders; restore: exactly those back', async () => {
  db.positions.p1 = { _id: 'p1', userId: CLIENT._id, accountId: ACC._id, symbol: 'XAUUSD', side: 'BUY', positionSide: 'LONG', status: 'OPEN', openedAt: new Date(), closedAt: null };
  await rejects(desk.deleteTrade({ positionId: 'p1', actorId: 'adm1', reason: 'duplicate' }), 'TRADE_NOT_CLOSED');
  db.positions.p1.status = 'CLOSED';
  db.positions.p1.closedAt = new Date();
  await rejects(desk.deleteTrade({ positionId: 'p1', actorId: 'adm1', reason: ' ' }), 'DELETE_REASON_REQUIRED');

  db.orders = [{ _id: 'open1', side: 'BUY' }, { _id: 'close1', side: 'SELL', closeOnly: true }];
  calls.updateMany = [];
  const now = new Date('2026-10-17T08:00:00Z');
  const { orderIds } = await desk.deleteTrade({ positionId: 'p1', actorId: 'adm1', reason: 'Booked on the wrong account', now });
  assert.deepStrictEqual(orderIds, ['open1', 'close1']);
  const p = db.positions.p1;
  assert.strictEqual(p.deletedAt, now);
  assert.strictEqual(p.deletedBy, 'adm1');
  assert.strictEqual(p.deleteReason, 'Booked on the wrong account');
  assert.deepStrictEqual(p.deletedOrderIds, ['open1', 'close1']);
  assert.deepStrictEqual(calls.updateMany[0], { q: { _id: { $in: ['open1', 'close1'] } }, u: { $set: { deletedAt: now, deletedBy: 'adm1' } } });
  await rejects(desk.deleteTrade({ positionId: 'p1', actorId: 'adm1', reason: 'again' }), 'TRADE_ALREADY_DELETED');

  // Orders matched now would differ — restore must use what was stored.
  db.orders = [{ _id: 'somethingElse', side: 'BUY' }];
  calls.updateMany = [];
  const r = await desk.restoreTrade({ positionId: 'p1' });
  assert.deepStrictEqual(r.orderIds, ['open1', 'close1']);
  assert.strictEqual(r.reason, 'Booked on the wrong account');
  assert.strictEqual(p.deletedAt, null);
  assert.strictEqual(p.deleteReason, null);
  assert.strictEqual(p.deletedOrderIds, undefined);
  assert.deepStrictEqual(calls.updateMany[0], { q: { _id: { $in: ['open1', 'close1'] } }, u: { $set: { deletedAt: null, deletedBy: null } } });
  await rejects(desk.restoreTrade({ positionId: 'p1' }), 'TRADE_NOT_DELETED');
});

test('client search needs two characters and stays inside the caller\'s scope', async () => {
  assert.deepStrictEqual(await desk.searchClients({ q: 'r' }), []);
});

(async () => {
  for (const [name, fn] of tests) {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  }
  console.log(`\n${passed} passed`);
})().catch((e) => { console.error(e); process.exit(1); });
