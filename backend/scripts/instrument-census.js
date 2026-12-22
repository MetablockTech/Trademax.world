#!/usr/bin/env node
/**
 * Why does the app show N markets?
 *
 * `GET /instruments` is not "every row in the collection". It drops three
 * kinds of instrument, and each one is a different decision by a different
 * person — an admin disabling a symbol, an admin hiding it from traders, and
 * the app itself keeping options out of the general lists. When the count on
 * screen looks low, the only useful question is WHICH of those three is
 * removing the rows, and no amount of staring at the UI answers it.
 *
 * READ-ONLY. Prints the census, then the same filter the controller applies.
 *
 *   node scripts/instrument-census.js
 *   node scripts/instrument-census.js --hidden     also list what is hidden
 */
require('dotenv').config();
const mongoose = require('mongoose');

const SHOW_HIDDEN = process.argv.includes('--hidden');
const pad = (v, n) => String(v).padEnd(n);
const num = (v, n = 5) => String(v).padStart(n);

(async () => {
  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000, family: 4 });
  const Instrument = require('../src/models/Instrument');

  const total = await Instrument.countDocuments({});
  // The exact filter the trader-facing list builds (see instrumentController
  // #list): active, not hidden from users, not an option.
  const visible = { isActive: true, userVisible: { $ne: false }, segment: { $ne: 'OPT' } };
  const shown = await Instrument.countDocuments(visible);

  console.log(`\n═══ Instrument census ═══\n`);
  console.log(`  ${num(total)}  rows in the collection`);
  console.log(`  ${num(shown)}  reach the app  ← this is the "N markets" number\n`);

  const dropped = [
    ['isActive: false      (admin disabled it)', { isActive: false }],
    ['userVisible: false   (admin hid it from traders)', { userVisible: false, isActive: true }],
    ["segment: 'OPT'       (options, kept out of general lists)", { segment: 'OPT', isActive: true }],
  ];
  console.log('  Removed by each filter (a row can be caught by more than one):');
  for (const [label, q] of dropped) {
    console.log(`    ${num(await Instrument.countDocuments(q))}  ${label}`);
  }

  // What actually reaches the app, by category and segment — this is the shape
  // a trader sees, and it is where a missing asset class shows up as a zero.
  const byCategory = await Instrument.aggregate([
    { $match: visible },
    { $group: { _id: { category: '$category', segment: '$segment' }, n: { $sum: 1 } } },
    { $sort: { n: -1 } },
  ]);
  console.log('\n  What the app shows, by category:');
  for (const r of byCategory) {
    console.log(`    ${num(r.n)}  ${pad(r._id.category || '(none)', 12)} ${r._id.segment || ''}`);
  }

  // A symbol with no price is present but useless — it renders as a dash and
  // cannot be traded, so it is worth separating from "missing entirely".
  const noPrice = { $or: [{ lastPrice: null }, { lastPrice: { $exists: false } }, { lastPrice: '0' }, { lastPrice: 0 }] };
  const priceless = await Instrument.countDocuments({ ...visible, ...noPrice });
  if (priceless) console.log(`\n  ${num(priceless)}  of those have NO price yet (they render, but as a dash)`);

  // Which feed is meant to price each group, and whether it is actually doing
  // it. This is the number that decides whether adding instruments helps: a
  // row whose provider has no live feed is not a market, it is a dash. Adding
  // 300 of them makes the catalogue look broken, not bigger.
  const byProvider = await Instrument.aggregate([
    { $match: visible },
    {
      $group: {
        _id: { provider: { $ifNull: ['$externalProvider', '(none)'] }, category: '$category' },
        n: { $sum: 1 },
        priced: {
          $sum: {
            $cond: [{ $in: ['$lastPrice', [null, 0, '0', undefined]] }, 0, 1],
          },
        },
      },
    },
    { $sort: { n: -1 } },
  ]);
  console.log('\n  Feed coverage — priced / total, by provider:');
  for (const r of byProvider) {
    const gap = r.n - r.priced;
    console.log(`    ${num(r.priced, 4)}/${pad(r.n, 4)} ${pad(r._id.provider, 12)} ${pad(r._id.category || '', 10)}`
      + (gap ? `  ← ${gap} with no price` : ''));
  }

  if (SHOW_HIDDEN) {
    const rows = await Instrument.find({ $or: [{ isActive: false }, { userVisible: false }] })
      .select('symbol category segment isActive userVisible').sort({ category: 1, symbol: 1 }).lean();
    console.log(`\n  Hidden or disabled (${rows.length}):`);
    for (const r of rows) {
      console.log(`    ${pad(r.symbol, 16)} ${pad(r.category || '', 10)} ${pad(r.segment || '', 6)}`
        + `${r.isActive === false ? ' disabled' : ''}${r.userVisible === false ? ' hidden-from-traders' : ''}`);
    }
  } else {
    console.log('\n  Pass --hidden to list exactly which symbols are disabled or hidden.');
  }

  console.log('');
  await mongoose.disconnect();
})().catch((e) => { console.error(e); process.exit(1); });
