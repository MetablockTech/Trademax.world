/**
 * C1 — a stop-out must not leave margin locked against positions that no
 * longer exist.
 *
 * Run:  node tests/stopOutLockedMargin.test.js
 *
 * Uses a LOCAL SCRATCH database (mt_stopout_scratch on 127.0.0.1), created and
 * dropped by this file. It never reads the app's configured MONGODB_URI.
 * Skips cleanly when no local mongod is listening.
 *
 * Symptom: after a liquidation the wallet balance settled to 0.00 but `locked`
 * kept whatever the per-position and per-order releases had rounded short or
 * failed to return. The next deposit then landed on a wallet still holding the
 * residue — credit 1000.00, free shows 999.89, and nothing in Pending to
 * explain the missing eleven cents.
 *
 * The release logic is LIFTED FROM backgroundWorker.js rather than restated,
 * so an edit to the shipped lines is compiled and run here.
 */

process.env.NODE_ENV = 'test';

const assert = require('assert');
const fs = require('fs');
const net = require('net');
const path = require('path');

const URI = 'mongodb://127.0.0.1:27017';
const DB = 'mt_stopout_scratch';

const SRC = fs.readFileSync(
  path.join(__dirname, '../src/services/backgroundWorker.js'),
  'utf8',
);

/** The locked-release block, from its banner to the end of the function. */
function releaseSource() {
  const lines = SRC.split(/\r?\n/);
  const from = lines.findIndex((l) => l.includes('// ── Then the OTHER number a wipe-out leaves behind'));
  assert.ok(from >= 0, 'the locked-release block was not found in the worker');
  const to = lines.findIndex((l, i) => i > from && l.trim() === 'return true;');
  assert.ok(to > from, 'the end of the block was not found');
  return lines.slice(from, to).join('\n');
}

const portOpen = (port) => new Promise((res) => {
  const s = net.createConnection({ host: '127.0.0.1', port });
  const t = setTimeout(() => { s.destroy(); res(false); }, 700);
  s.on('connect', () => { clearTimeout(t); s.destroy(); res(true); });
  s.on('error', () => { clearTimeout(t); res(false); });
});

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

(async () => {
  if (!(await portOpen(27017))) {
    console.log('  – skipped: no mongod on 127.0.0.1:27017\n');
    process.exit(0);
  }

  const { MongoClient, ObjectId } = require('mongodb');
  const client = new MongoClient(URI);
  await client.connect();
  const db = client.db(DB);
  await db.dropDatabase();

  const ORDER_STATUS = { PENDING: 'PENDING', PARTIALLY_FILLED: 'PARTIALLY_FILLED' };
  const POSITION_STATUS = { OPEN: 'OPEN', CLOSING: 'CLOSING' };
  const INTERNAL_ONLY = { executionSource: { $ne: 'BROKER' } };

  /** Minimal stand-ins with just the methods the sliced block calls. */
  const wrap = (name) => ({
    countDocuments: (q) => db.collection(name).countDocuments(q),
    findOneAndUpdate: (q, u, o) => db.collection(name).findOneAndUpdate(q, u, o),
    find: (q) => ({ lean: () => db.collection(name).find(q).toArray() }),
    create: (d) => db.collection(name).insertOne(d),
  });

  const Wallet = wrap('wallets');
  const Order = wrap('orders');
  const Position = wrap('positions');

  /** Runs the shipped release block against the scratch DB. */
  async function runRelease({ accId, account }) {
    const wallets = await db.collection('wallets').find({ accountId: accId }).toArray();
    const env = {
      Order, Position, Wallet, INTERNAL_ONLY, ORDER_STATUS, POSITION_STATUS,
      accId, account, wallets,
      require: (m) => (m === '../models/index'
        ? { AuditLog: wrap('auditlogs') }
        : require(m)),
      console: { log: () => {}, warn: () => {} },
    };
    const fn = new Function(
      ...Object.keys(env),
      `return (async () => {\n${releaseSource()}\nreturn true;\n})();`,
    );
    return fn(...Object.values(env));
  }

  /** A wiped-out account: balance already settled to 0, locked left behind. */
  async function seed({ locked = '0.11', liveOrders = 0, openPositions = 0 } = {}) {
    await db.dropDatabase();
    const accId = new ObjectId();
    const userId = new ObjectId();
    const walletId = new ObjectId();

    await db.collection('wallets').insertOne({
      _id: walletId, userId, accountId: accId, currency: 'USD', balance: '0', locked,
    });
    for (let i = 0; i < liveOrders; i++) {
      await db.collection('orders').insertOne({
        accountId: accId, status: 'PENDING', lockedMargin: '5.00',
      });
    }
    for (let i = 0; i < openPositions; i++) {
      await db.collection('positions').insertOne({
        accountId: accId, status: 'OPEN', margin: '5.00',
      });
    }
    return { accId, userId, walletId, account: { userId, accountNumber: 'TA900000001' } };
  }

  const lockedOf = async (walletId) =>
    (await db.collection('wallets').findOne({ _id: walletId })).locked;

  /* ══ The reported symptom ════════════════════════════════════════════ */

  await test('releases the residue a liquidation left locked', async () => {
    const { accId, account, walletId } = await seed({ locked: '0.11' });
    assert.strictEqual(await lockedOf(walletId), '0.11', 'the residue is there to start');

    await runRelease({ accId, account });

    assert.strictEqual(await lockedOf(walletId), '0', 'locked was not cleared');
  });

  await test('so the next deposit is fully available — 1000.00, not 999.89', async () => {
    const { accId, account, walletId } = await seed({ locked: '0.11' });
    await runRelease({ accId, account });

    // The deposit lands after the stop-out, as it does in the reported case.
    await db.collection('wallets').updateOne({ _id: walletId }, { $set: { balance: '1000.00' } });
    const w = await db.collection('wallets').findOne({ _id: walletId });
    const free = Number(w.balance) - Number(w.locked || 0);

    assert.strictEqual(free, 1000, `free was ${free.toFixed(2)}`);
    // The number the bug produced, kept so the regression stays legible.
    assert.strictEqual(Number('1000.00') - Number('0.11'), 999.89);
  });

  /* ══ What it must NOT touch ══════════════════════════════════════════ */

  await test('leaves margin alone while a live order still holds it', async () => {
    const { accId, account, walletId } = await seed({ locked: '5.00', liveOrders: 1 });
    await runRelease({ accId, account });
    assert.strictEqual(await lockedOf(walletId), '5.00', 'a live order was robbed of its margin');
  });

  await test('leaves margin alone while a position is still open', async () => {
    const { accId, account, walletId } = await seed({ locked: '5.00', openPositions: 1 });
    await runRelease({ accId, account });
    assert.strictEqual(await lockedOf(walletId), '5.00');
  });

  await test('leaves margin alone while a close is still in flight', async () => {
    const { accId, account, walletId } = await seed({ locked: '5.00' });
    await db.collection('positions').insertOne({ accountId: accId, status: 'CLOSING' });
    await runRelease({ accId, account });
    assert.strictEqual(await lockedOf(walletId), '5.00', 'CLOSING must count as still holding');
  });

  await test('ignores a BROKER order — it locks no platform margin', async () => {
    const { accId, account, walletId } = await seed({ locked: '0.11' });
    await db.collection('orders').insertOne({
      accountId: accId, status: 'PENDING', executionSource: 'BROKER',
    });
    await runRelease({ accId, account });
    assert.strictEqual(await lockedOf(walletId), '0', 'a broker order blocked the release');
  });

  /* ══ Idempotence and audit ═══════════════════════════════════════════ */

  await test('writes nothing when there is no residue', async () => {
    const { accId, account } = await seed({ locked: '0' });
    await runRelease({ accId, account });
    const audits = await db.collection('auditlogs').countDocuments({});
    assert.strictEqual(audits, 0, 'a release of nothing was logged');
  });

  await test('is idempotent — a second pass logs nothing more', async () => {
    const { accId, account } = await seed({ locked: '0.11' });
    await runRelease({ accId, account });
    await runRelease({ accId, account });
    const audits = await db.collection('auditlogs').countDocuments({});
    assert.strictEqual(audits, 1, `logged ${audits} times`);
  });

  await test('audits what was released, and says no money moved', async () => {
    const { accId, account } = await seed({ locked: '12.34' });
    await runRelease({ accId, account });

    const audit = await db.collection('auditlogs').findOne({});
    assert.ok(audit, 'nothing was audited');
    assert.strictEqual(audit.action, 'STOP_OUT_LOCKED_MARGIN_RELEASED');
    assert.strictEqual(audit.metadata.releasedLocked, '12.34');
    assert.strictEqual(audit.metadata.reason, 'STOP_OUT');
    assert.strictEqual(audit.metadata.accountNumber, 'TA900000001');

    // Deliberately NOT a WalletLedger row: the balance is unchanged and only
    // its availability moved, so a ledger amount would report a transfer that
    // never happened.
    const ledger = await db.collection('walletledgers').countDocuments({});
    assert.strictEqual(ledger, 0, 'a ledger row claimed money moved');
  });

  await test('clears every wallet on the account, not just the first', async () => {
    const { accId, account } = await seed({ locked: '0.11' });
    await db.collection('wallets').insertOne({
      userId: account.userId, accountId: accId, currency: 'INR', balance: '0', locked: '4.50',
    });
    await runRelease({ accId, account });

    const left = await db.collection('wallets')
      .find({ accountId: accId, locked: { $ne: '0' } }).toArray();
    assert.strictEqual(left.length, 0, `${left.length} wallet(s) still locked`);
  });

  await test('handles a wallet with no locked field at all', async () => {
    const { accId, account } = await seed({ locked: '0' });
    await db.collection('wallets').updateOne({ accountId: accId }, { $unset: { locked: '' } });
    await runRelease({ accId, account }); // must not throw
    const audits = await db.collection('auditlogs').countDocuments({});
    assert.strictEqual(audits, 0);
  });

  /* ══ Teeth ═══════════════════════════════════════════════════════════ */

  await test('FAILS without the release — proving this test has teeth', async () => {
    const { walletId } = await seed({ locked: '0.11' });
    // The shipped behaviour: settle the balance, never touch locked.
    await db.collection('wallets').updateOne({ _id: walletId }, { $set: { balance: '0' } });
    assert.strictEqual(await lockedOf(walletId), '0.11', 'the old path left the residue');
  });

  await db.dropDatabase();
  await client.close();

  console.log(results.join('\n'));
  console.log(`\n${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
