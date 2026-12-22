#!/usr/bin/env node
/**
 * Bring existing accounts onto a single USD wallet.
 *
 *   node scripts/consolidate-account-currency.js            # dry run (default)
 *   node scripts/consolidate-account-currency.js --apply
 *   node scripts/consolidate-account-currency.js --account TA908878920
 *
 * Accounts used to be opened in INR while every deposit credited USD, so an
 * account can hold TWO wallets in two currencies. The summary screens then
 * disagree by the converted value of the leftover — and that gap drifts on its
 * own as the rate moves, so the two numbers are never wrong by the same amount
 * twice. New accounts are USD (see userController / authController); this is
 * for the ones already open.
 *
 * DRY RUN BY DEFAULT. Nothing is written without --apply.
 *
 * It REFUSES, per account, when:
 *
 *   • a non-USD wallet has locked margin — that money is reserved against
 *     something live, and converting the balance underneath a reservation
 *     leaves the two disagreeing about what is held;
 *   • the account has OPEN positions — their margin and P&L are denominated
 *     in the account's currency, and changing it mid-position reprices
 *     exposure the trader never asked to reprice;
 *   • there is no configured rate for the currency — a 1:1 guess here is the
 *     same failure this whole exercise exists to remove.
 *
 * A refusal is reported, never worked around.
 */
require('dotenv').config();
const mongoose = require('mongoose');

const APPLY = process.argv.includes('--apply');
const accIdx = process.argv.indexOf('--account');
const ONLY_ACCOUNT = accIdx > -1 ? process.argv[accIdx + 1] : null;

const BASE = 'USD';
const n = (v) => Number(v) || 0;
const money = (v) => n(v).toFixed(2);

(async () => {
  const uri = process.env.MONGODB_URI || process.env.MONGO_URI;
  if (!uri) throw new Error('MONGODB_URI is not set');
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000, family: 4 });
  const db = mongoose.connection.db;

  const currencyService = require('../src/services/currencyService');

  const accFilter = ONLY_ACCOUNT ? { accountNumber: ONLY_ACCOUNT } : {};
  const accounts = await db.collection('tradingaccounts').find(accFilter).toArray();
  const accIds = accounts.map((a) => a._id);

  const wallets = await db.collection('wallets').find({ accountId: { $in: accIds } }).toArray();
  const byAccount = new Map();
  for (const w of wallets) {
    const k = String(w.accountId);
    if (!byAccount.has(k)) byAccount.set(k, []);
    byAccount.get(k).push(w);
  }

  // One query, not one per account.
  const openPositions = await db.collection('positions').aggregate([
    { $match: { accountId: { $in: accIds }, status: { $in: ['OPEN', 'CLOSING'] } } },
    { $group: { _id: '$accountId', count: { $sum: 1 } } },
  ]).toArray();
  const openBy = new Map(openPositions.map((r) => [String(r._id), r.count]));

  const plan = [];
  const refused = [];
  let alreadyClean = 0;

  for (const acc of accounts) {
    const k = String(acc._id);
    const ws = byAccount.get(k) || [];
    const foreign = ws.filter((w) => String(w.currency || '').toUpperCase() !== BASE);

    if (!foreign.length && String(acc.baseCurrency || '').toUpperCase() === BASE) {
      alreadyClean++;
      continue;
    }

    const why = [];

    const open = openBy.get(k) || 0;
    if (open) why.push(`${open} open position(s)`);

    for (const w of foreign) {
      if (n(w.locked) > 0) {
        why.push(`${w.currency} wallet holds ${money(w.locked)} locked`);
      }
      if (!currencyService.isSupported(w.currency)) {
        why.push(`no configured rate for ${w.currency}`);
      }
    }

    if (why.length) {
      refused.push({ acc, why, foreign });
      continue;
    }

    // What each foreign balance is worth in USD. strict, so a currency that
    // cannot be quoted throws rather than converting at 1:1 — and it has
    // already been screened out above, so this is belt and braces.
    const legs = [];
    for (const w of foreign) {
      const conv = await currencyService.toBase(w.currency, n(w.balance), { strict: true });
      legs.push({ wallet: w, usd: n(conv.baseAmount), rate: conv.rate });
    }

    plan.push({ acc, legs, hasUsdWallet: ws.some((w) => String(w.currency).toUpperCase() === BASE) });
  }

  /* ── Report ──────────────────────────────────────────────────────── */

  console.log(`\n── Account currency consolidation ${APPLY ? '(APPLYING)' : '(dry run)'} ──`);
  console.log(`accounts scanned : ${accounts.length}`);
  console.log(`already USD-only : ${alreadyClean}`);
  console.log(`would consolidate: ${plan.length}`);
  console.log(`refused          : ${refused.length}`);

  if (plan.length) {
    console.log('\nTo consolidate:');
    for (const p of plan) {
      const sum = p.legs.reduce((t, l) => t + l.usd, 0);
      console.log(
        `  ${p.acc.accountNumber}  ` +
        p.legs.map((l) => `${money(l.wallet.balance)} ${l.wallet.currency} @${l.rate}`).join(' + ') +
        `  →  +${money(sum)} USD` + (p.hasUsdWallet ? '' : '  (opens a USD wallet)'),
      );
    }
  }

  if (refused.length) {
    console.log('\nRefused — resolve these by hand, they are not cleanup:');
    for (const r of refused) {
      console.log(`  ${r.acc.accountNumber}: ${r.why.join('; ')}`);
    }
  }

  if (!APPLY) {
    console.log('\nNothing was changed. Re-run with --apply to write.\n');
    await mongoose.disconnect();
    return;
  }

  /* ── Apply ───────────────────────────────────────────────────────── */

  let done = 0;
  for (const p of plan) {
    const sum = p.legs.reduce((t, l) => t + l.usd, 0);

    // Re-assert the preconditions inside the write window. A position opened
    // or margin locked between the scan and here must not be run over.
    const stillOpen = await db.collection('positions').countDocuments({
      accountId: p.acc._id, status: { $in: ['OPEN', 'CLOSING'] },
    });
    if (stillOpen) {
      console.log(`  ! ${p.acc.accountNumber}: a position opened during the run — skipped`);
      continue;
    }

    let blocked = false;
    for (const leg of p.legs) {
      const fresh = await db.collection('wallets').findOne({ _id: leg.wallet._id });
      if (!fresh || n(fresh.locked) > 0 || String(fresh.balance) !== String(leg.wallet.balance)) {
        console.log(`  ! ${p.acc.accountNumber}: ${leg.wallet.currency} wallet changed during the run — skipped`);
        blocked = true;
        break;
      }
    }
    if (blocked) continue;

    // Credit the USD wallet (creating it if this account has none), then zero
    // the foreign ones. Credit FIRST: if the run dies between the two, the
    // account is over-counted rather than short, and the next dry run shows it.
    await db.collection('wallets').updateOne(
      { userId: p.acc.userId, accountId: p.acc._id, currency: BASE },
      {
        $inc: { balanceNum: 0 },
        $setOnInsert: { userId: p.acc.userId, accountId: p.acc._id, currency: BASE, locked: '0' },
      },
      { upsert: true },
    );
    const usdWallet = await db.collection('wallets').findOne({
      userId: p.acc.userId, accountId: p.acc._id, currency: BASE,
    });
    const before = n(usdWallet.balance);
    await db.collection('wallets').updateOne(
      { _id: usdWallet._id },
      { $set: { balance: (before + sum).toFixed(2) } },
    );

    for (const leg of p.legs) {
      await db.collection('wallets').updateOne(
        { _id: leg.wallet._id, locked: { $in: ['0', 0, null] } },
        { $set: { balance: '0' } },
      );
      await db.collection('walletledgers').insertOne({
        walletId: leg.wallet._id,
        userId: p.acc.userId,
        accountId: p.acc._id,
        type: 'ADJUSTMENT',
        currency: leg.wallet.currency,
        amount: (-n(leg.wallet.balance)).toFixed(2),
        balanceAfter: '0',
        referenceType: 'CURRENCY_CONSOLIDATION',
        note: `Converted to ${money(leg.usd)} USD at ${leg.rate} and moved to the USD wallet`,
        createdAt: new Date(),
      });
    }

    await db.collection('walletledgers').insertOne({
      walletId: usdWallet._id,
      userId: p.acc.userId,
      accountId: p.acc._id,
      type: 'ADJUSTMENT',
      currency: BASE,
      amount: `+${money(sum)}`,
      balanceAfter: (before + sum).toFixed(2),
      referenceType: 'CURRENCY_CONSOLIDATION',
      note: `Consolidated from ${p.legs.map((l) => `${money(l.wallet.balance)} ${l.wallet.currency}`).join(' + ')}`,
      createdAt: new Date(),
    });

    await db.collection('tradingaccounts').updateOne(
      { _id: p.acc._id },
      { $set: { baseCurrency: BASE } },
    );

    done++;
    console.log(`  ✓ ${p.acc.accountNumber}: +${money(sum)} USD`);
  }

  console.log(`\n${done} of ${plan.length} consolidated.\n`);
  await mongoose.disconnect();
})().catch(async (err) => {
  console.error(err.message);
  try { await mongoose.disconnect(); } catch (_) {}
  process.exit(1);
});
