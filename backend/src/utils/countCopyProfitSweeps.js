/**
 * READ-ONLY. Counts followers affected by the old copy-profit sweep.
 *
 *   node src/utils/countCopyProfitSweeps.js
 *
 * Before the A1 fix, a profitable copied trade moved the follower's ENTIRE
 * realized profit out of the trading account: the master's fee went to their
 * Main Wallet and the follower's net was re-credited to the follower's Main
 * Wallet. New trades no longer do that. This script says how much money is
 * sitting in Main Wallets because of the old rule, so the decision to migrate
 * (or not) is made against a number rather than a guess.
 *
 * It writes NOTHING. There is no migration here on purpose — moving a balance
 * a user can already see and may already have spent is a decision, not a
 * cleanup.
 */
require('dotenv').config();
const mongoose = require('mongoose');

const { SubscriptionTransaction } = require('../models/SubscriptionWallet');
const CopyTradeEarnings = require('../models/CopyTradeEarnings');

async function main() {
  const uri = process.env.MONGODB_URI || process.env.MONGO_URI;
  if (!uri) throw new Error('MONGODB_URI is not set');
  await mongoose.connect(uri);

  // The sweep wrote one CREDIT per settled position, reason COPY_PROFIT,
  // paymentRef `copynet:<followerPositionId>`. Both are gone from the code
  // now, so anything matching is historical by definition.
  const [byUser] = await Promise.all([
    SubscriptionTransaction.aggregate([
      { $match: { reason: 'COPY_PROFIT', transactionType: 'CREDIT' } },
      {
        $group: {
          _id: '$userId',
          rows: { $sum: 1 },
          totalUsd: { $sum: { $toDouble: '$amount' } },
          firstAt: { $min: '$createdAt' },
          lastAt: { $max: '$createdAt' },
        },
      },
      { $sort: { totalUsd: -1 } },
    ]),
  ]);

  const totalRows = byUser.reduce((n, u) => n + u.rows, 0);
  const totalUsd = byUser.reduce((n, u) => n + u.totalUsd, 0);

  const earnings = await CopyTradeEarnings.countDocuments({});
  const earningsWithNet = await CopyTradeEarnings.countDocuments({
    followerNetUsd: { $gt: 0 },
  });

  console.log('\n── Copy-profit sweep, historical ──────────────────────────');
  console.log(`followers affected : ${byUser.length}`);
  console.log(`sweep credits      : ${totalRows}`);
  console.log(`total swept (USD)  : ${totalUsd.toFixed(2)}`);
  console.log(`\nCopyTradeEarnings rows : ${earnings} (${earningsWithNet} with a non-zero net)`);

  if (byUser.length) {
    console.log('\nPer follower (largest first):');
    for (const u of byUser) {
      console.log(
        `  ${String(u._id)}  ${String(u.rows).padStart(4)} rows  ` +
        `$${u.totalUsd.toFixed(2).padStart(10)}  ` +
        `${new Date(u.firstAt).toISOString().slice(0, 10)} → ${new Date(u.lastAt).toISOString().slice(0, 10)}`,
      );
    }
  }
  console.log('\nNothing was changed.\n');

  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error(err.message);
  try { await mongoose.disconnect(); } catch (_) {}
  process.exit(1);
});
