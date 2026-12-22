#!/usr/bin/env node
/**
 * Print every wallet row behind a user's account figures.
 *
 * Why this exists: web and mobile disagreed on Balance (9,962.51 vs 9,720.14)
 * and there are four plausible reasons — a second wallet in another currency,
 * an FX rate difference, a stale screen, or one of them summing rows that
 * belong to a different account. Only the rows themselves distinguish those,
 * and every minute spent reasoning about it without them is a guess.
 *
 * READ-ONLY.
 *
 *   node scripts/account-balance-check.js user@example.com
 */
require('dotenv').config();
const mongoose = require('mongoose');

const who = process.argv[2];
if (!who) {
  console.error('Usage: node scripts/account-balance-check.js <email | userId>');
  process.exit(1);
}

const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const f2 = (v) => n(v).toFixed(2);

(async () => {
  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000, family: 4 });

  const User = require('../src/models/User');
  const TradingAccount = require('../src/models/TradingAccount');
  const { Wallet } = require('../src/models/Wallet');
  const Position = require('../src/models/Position');
  const Instrument = require('../src/models/Instrument');

  const user = mongoose.Types.ObjectId.isValid(who)
    ? await User.findById(who)
    : await User.findOne({ email: String(who).toLowerCase() });
  if (!user) { console.error(`No user matches "${who}".`); process.exit(1); }

  // The same rate /api/fx/usdinr serves, so this script cannot disagree
  // with the screens it is meant to explain.
  const currencyService = require('../src/services/currencyService');
  const fxRate = Number(await currencyService.getUsdInrRate()) || 88;

  const accounts = await TradingAccount.find({ userId: user._id }).lean();
  const wallets = await Wallet.find({ userId: user._id }).lean();

  console.log(`\n═══ ${user.email} ═══`);
  console.log(`  accounts: ${accounts.length}   wallet rows: ${wallets.length}\n`);

  for (const a of accounts) {
    const mine = wallets.filter((w) => String(w.accountId) === String(a._id));
    console.log(`── ${a.accountNumber}  type=${a.accountType}  base=${a.baseCurrency}  active=${a.isActive}`);

    if (!mine.length) {
      console.log('     (no wallet rows — every figure for this account reads as zero)');
    }
    for (const w of mine) {
      console.log(`     ${String(w.currency).padEnd(5)} balance ${String(w.balance).padStart(14)}   locked ${String(w.locked).padStart(10)}`);
    }

    // What each consumer computes, side by side. A difference here IS the bug.
    //
    // Converted at the SAME live rate the clients use. An earlier version of
    // this script summed foreign rows at par, which matched neither the web
    // nor the app and made a plain FX difference look like a totalling bug.
    const base = String(a.baseCurrency).toUpperCase();
    const conv = (v, ccy) => {
      const from = String(ccy || base).toUpperCase();
      if (from === base) return n(v);
      if (from === 'USD' && base === 'INR') return n(v) * fxRate;
      if (from === 'INR' && base === 'USD') return n(v) / fxRate;
      return n(v); // unknown pair — at par, never dropped
    };
    const sameCcy = mine.filter((w) => String(w.currency).toUpperCase() === base);
    const sumAll = mine.reduce((s, w) => s + conv(w.balance, w.currency), 0);
    const sumBase = sameCcy.reduce((s, w) => s + n(w.balance), 0);
    const lockedAll = mine.reduce((s, w) => s + conv(w.locked, w.currency), 0);

    console.log(`     rolled up @ ${fxRate} USD/INR        : balance ${f2(sumAll)}  locked ${f2(lockedAll)}`);
    if (mine.length > sameCcy.length) {
      console.log(`     base-currency rows only            : balance ${f2(sumBase)}   <- FX is carrying the difference`);
    }

    // Open positions and their marked P&L — the other half of equity.
    const open = await Position.find({ accountId: a._id, status: 'OPEN' }).lean();
    if (open.length) {
      const instIds = [...new Set(open.map((p) => String(p.instrumentId)))];
      const insts = await Instrument.find({ _id: { $in: instIds } }).select('_id symbol lastPrice quoteCurrency').lean();
      const byId = new Map(insts.map((i) => [String(i._id), i]));
      let floating = 0;
      for (const p of open) {
        const inst = byId.get(String(p.instrumentId));
        const mark = n(inst?.lastPrice || p.entryPrice);
        const entry = n(p.entryPrice);
        const qty = n(p.quantity);
        const pnl = p.side === 'BUY' ? (mark - entry) * qty : (entry - mark) * qty;
        floating += pnl;
        console.log(`     position ${String(inst?.symbol || p.instrumentId).padEnd(10)} ${p.side} ${qty}  entry ${entry}  mark ${mark}  quote ${inst?.quoteCurrency || '?'}  pnl ${f2(pnl)}`);
      }
      console.log(`     floating P&L total                 : ${f2(floating)}`);
      console.log(`     equity (rolled-up balance + float)  : ${f2(sumAll + floating)}`);
      console.log(`     free margin (equity - locked)       : ${f2(sumAll + floating - lockedAll)}`);
    } else {
      console.log(`     no open positions — equity equals balance: ${f2(sumAll)}`);
    }
    console.log('');
  }

  // The dashboard endpoint's own view, which is user-wide rather than
  // per-account — the distinction that made equity read as zero.
  const { ACCOUNT_TYPES } = require('../src/config/constants');
  const demoTypes = [ACCOUNT_TYPES.DEMO, ACCOUNT_TYPES.VIRTUAL];
  const live = accounts.filter((a) => !demoTypes.includes(a.accountType));
  const legacyLive = accounts.filter((a) => a.accountType === ACCOUNT_TYPES.REAL);
  console.log(`  /api/user/dashboard counts ${live.length} live account(s) after the fix, ${legacyLive.length} before it.`);
  if (live.length > 1) {
    console.log('  NOTE: it sums them ALL into one figure, so it can never be a per-account equity.');
  }

  console.log('');
  await mongoose.disconnect();
})().catch((e) => { console.error(e); process.exit(1); });
