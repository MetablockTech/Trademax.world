#!/usr/bin/env node
/**
 * Reconcile every wallet's `locked` against what SHOULD be holding it.
 *
 * Locked funds have exactly two legitimate owners:
 *   • live orders that reserved margin  (status PENDING / PARTIALLY_FILLED)
 *   • open positions                    (position.margin)
 *   • plus, on a wallet, any pending withdrawal that locked funds
 *
 * Anything locked beyond that is ORPHANED — an order that reserved margin and
 * was then rejected, cancelled or lost without the matching release. The user
 * sees it as "Pending orders hold" money they cannot use, with nothing in the
 * Pending tab to explain it.
 *
 * READ-ONLY by default. Pass --fix to release orphaned margin (it unlocks only
 * the unexplained remainder, never a live order's or an open position's).
 *
 *   node scripts/audit-locked-margin.js
 *   node scripts/audit-locked-margin.js --fix
 *   node scripts/audit-locked-margin.js --account TA908878920
 */
require('dotenv').config();
const mongoose = require('mongoose');

const FIX = process.argv.includes('--fix');
const accArgIdx = process.argv.indexOf('--account');
const ONLY_ACCOUNT = accArgIdx > -1 ? process.argv[accArgIdx + 1] : null;

const n = (v) => Number(v) || 0;
const money = (v) => n(v).toFixed(2);

(async () => {
  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000, family: 4 });
  const db = mongoose.connection.db;

  const accFilter = ONLY_ACCOUNT ? { accountNumber: ONLY_ACCOUNT } : {};
  const accounts = await db.collection('tradingaccounts').find(accFilter).toArray();
  const accById = new Map(accounts.map((a) => [String(a._id), a]));

  const wallets = await db.collection('wallets')
    .find({ accountId: { $in: accounts.map((a) => a._id) } }).toArray();

  // What legitimately holds margin right now.
  const liveOrders = await db.collection('orders').find({
    accountId: { $in: accounts.map((a) => a._id) },
    status: { $in: ['PENDING', 'PARTIALLY_FILLED'] },
  }).toArray();
  const openPositions = await db.collection('positions').find({
    accountId: { $in: accounts.map((a) => a._id) },
    status: 'OPEN',
  }).toArray();
  const pendingWithdrawals = await db.collection('withdrawals').find({
    accountId: { $in: accounts.map((a) => a._id) },
    status: { $in: ['PENDING', 'PROCESSING'] },
  }).toArray().catch(() => []);

  const sumBy = (rows, key, field) => {
    const m = new Map();
    for (const r of rows) {
      const k = String(r[key]);
      m.set(k, (m.get(k) || 0) + n(r[field]));
    }
    return m;
  };
  const orderMargin = sumBy(liveOrders, 'accountId', 'lockedMargin');
  const positionMargin = sumBy(openPositions, 'accountId', 'margin');
  const withdrawalHold = sumBy(pendingWithdrawals, 'accountId', 'amount');
  const orderCount = sumBy(liveOrders.map((o) => ({ accountId: o.accountId, one: 1 })), 'accountId', 'one');

  let orphanTotal = 0;
  let orphanAccounts = 0;

  for (const w of wallets) {
    const locked = n(w.locked);
    if (locked <= 0) continue;
    const k = String(w.accountId);
    const acc = accById.get(k);
    const expected = (orderMargin.get(k) || 0) + (positionMargin.get(k) || 0) + (withdrawalHold.get(k) || 0);
    const orphan = locked - expected;
    if (orphan <= 0.005) continue;

    orphanAccounts += 1;
    orphanTotal += orphan;
    console.log(`${acc?.accountNumber || k}  (${w.currency})`);
    console.log(`   locked in wallet            ${money(locked)}`);
    console.log(`   live orders (${orderCount.get(k) || 0})           ${money(orderMargin.get(k))}`);
    console.log(`   open positions (${openPositions.filter((p) => String(p.accountId) === k).length})        ${money(positionMargin.get(k))}`);
    console.log(`   pending withdrawals         ${money(withdrawalHold.get(k))}`);
    console.log(`   >>> ORPHANED, unusable      ${money(orphan)}`);

    if (FIX) {
      const res = await db.collection('wallets').updateOne(
        { _id: w._id },
        [{ $set: { locked: { $toString: { $max: [0, { $subtract: [{ $toDouble: '$locked' }, orphan] }] } } } }]
      );
      await db.collection('walletledgers').insertOne({
        walletId: w._id, userId: w.userId, accountId: w.accountId,
        type: 'ADJUSTMENT', currency: w.currency,
        amount: '0', balanceAfter: w.balance,
        referenceType: 'reconciliation', referenceId: null,
        note: `Released ${money(orphan)} ${w.currency} of orphaned margin — no live order, position or withdrawal held it`,
        dedupeKey: `ORPHAN_RELEASE:${w._id}:${Date.now()}`,
        createdAt: new Date(),
      });
      console.log(`   released (${res.modifiedCount} wallet updated, ledger entry written)`);
    }
    console.log('');
  }

  if (!orphanAccounts) console.log('No orphaned locked margin found.');
  else {
    console.log(`${orphanAccounts} account(s) holding ${money(orphanTotal)} of orphaned margin.`);
    if (!FIX) console.log('Run again with --fix to release it.');
  }

  await mongoose.disconnect();
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
