/**
 * READ-ONLY. Razorpay deposits that were credited but left PENDING.
 *
 * Until Phase 4, Razorpay verify / webhook credited the wallet and then saved
 * the deposit as `COMPLETED` — a status the Deposit model refuses — so the
 * row stayed PENDING. Confirming such a row in Admin → Deposits credits the
 * same money a second time (confirm has no dedupe key).
 *
 * This lists them so nobody confirms them: a PENDING RAZORPAY deposit with a
 * ledger credit pointing at it. It prints ids and dates only — no amounts,
 * no balances, no user details — and writes nothing.
 *
 *   docker exec fx-backend node scripts/check-stuck-razorpay.js
 */
require('dotenv').config();
const mongoose = require('mongoose');

(async () => {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is not set');
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000, family: 4 });
  const db = mongoose.connection.db;

  const pending = await db.collection('deposits')
    .find({ method: 'RAZORPAY', status: 'PENDING' }, { projection: { _id: 1, createdAt: 1 } })
    .toArray();
  const credited = pending.length
    ? await db.collection('walletledgers').distinct('referenceId', {
      referenceType: 'deposit',
      referenceId: { $in: pending.map((d) => d._id) },
      dedupeKey: { $regex: '^RAZORPAY:' },
    })
    : [];
  const stuck = new Set(credited.map(String));

  console.log(`PENDING Razorpay deposits: ${pending.length}`);
  console.log(`  of which ALREADY CREDITED (do NOT confirm): ${stuck.size}`);
  for (const d of pending.filter((x) => stuck.has(String(x._id)))) {
    console.log(`  ${d._id}  ${d.createdAt ? new Date(d.createdAt).toISOString() : ''}`);
  }
  await mongoose.disconnect();
})().catch(async (e) => {
  console.error(e.message);
  try { await mongoose.disconnect(); } catch (_) { /* */ }
  process.exit(1);
});
