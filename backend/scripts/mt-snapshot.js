#!/usr/bin/env node
/**
 * Print the RAW MetaApi account state for one user, exactly as MetaApi returns
 * it, next to what our mappers make of it.
 *
 * Why this exists: when the web Portfolio and the MT mobile app disagree, there
 * are only two possibilities — our mapping is wrong, or the two screens were
 * looking at different account states. Guessing between them wastes a day; this
 * shows both sides of the mapping in one shot so the answer is visible.
 *
 * READ-ONLY. It opens the same RPC connection the trading path uses, so it also
 * doubles as a connectivity check.
 *
 *   node scripts/mt-snapshot.js user@example.com
 *   node scripts/mt-snapshot.js 507f1f77bcf86cd799439011
 */
require('dotenv').config();
const mongoose = require('mongoose');

const who = process.argv[2];
if (!who) {
  console.error('Usage: node scripts/mt-snapshot.js <email | userId>');
  process.exit(1);
}

const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const f2 = (v) => n(v).toFixed(2);
// Fixed columns: a value that overflows its width must not glue itself to the
// next one — that is how '7.57' and '7.57' printed as '7.577.57'.
const row = (label, ours, theirs, field = '') => console.log(
  '  ' + String(label).padEnd(22) + String(ours).padStart(12) + String(theirs).padStart(14) + (field ? '   ' + field : ''),
);

(async () => {
  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000, family: 4 });

  const User = require('../src/models/User');
  const BrokerConnection = require('../src/models/BrokerConnection');

  const user = mongoose.Types.ObjectId.isValid(who)
    ? await User.findById(who)
    : await User.findOne({ email: String(who).toLowerCase() });
  if (!user) { console.error(`No user matches "${who}".`); process.exit(1); }

  const conns = await BrokerConnection.find({ userId: user._id }).lean();
  const mt = conns.filter((c) => /METATRADER|PEPPERSTONE|EXNESS|ICMARKETS|XM/i.test(c.broker));
  if (!mt.length) {
    console.error(`${user.email} has no MetaTrader-family connection. Found: ${conns.map((c) => c.broker).join(', ') || 'none'}`);
    process.exit(1);
  }

  const { MetaApiClient } = require('../src/brokers/metaapi/MetaApiClient');
  const makeMappers = require('../src/brokers/metaapi/mappers');
  const config = require('../src/brokers/metaapi/config');
  const connectionService = require('../src/services/broker/brokerConnection.service');
  // The portfolio service routes through the registry, and a bare script has
  // not registered anything — without this it fails with 'not supported on
  // this platform'. startSync:false keeps the reconciliation loop out of a
  // one-shot diagnostic.
  const brokers = require('../src/brokers');
  brokers.init({ startSync: false });

  for (const conn of mt) {
    // Credentials are encrypted and `select: false`. getCredentials is the one
    // decryption path in the codebase — going through it means this script sees
    // exactly the account the trading path sees, and no key handling is copied.
    let creds = null;
    try {
      creds = await connectionService.getCredentials(user._id, conn.broker);
    } catch (err) {
      console.log(`\n═══ ${conn.broker} ═══\n  Could not load credentials: ${err.message}`);
      continue;
    }
    const accountId = creds.brokerClientId || creds.accessToken || null;
    console.log(`\n═══ ${conn.broker}  ·  ${user.email}  ·  MetaApi account ${accountId || '(none stored)'}  ·  status ${conn.status} ═══`);
    if (!accountId) { console.log('  No accountId stored — nothing to query.'); continue; }

    const client = new MetaApiClient(conn.broker);
    const m = makeMappers(config.suffixFor(conn.broker));

    let info;
    try {
      info = await client.accountInformation(accountId);
    } catch (err) {
      console.log(`  accountInformation failed: ${err.code || ''} ${err.message}`);
      continue;
    }

    console.log('\n  RAW accountInformation from MetaApi:');
    console.log('  ' + JSON.stringify(info, null, 2).split('\n').join('\n  '));

    const funds = m.toFunds(info);
    console.log('\n  What the Portfolio card shows:');
    row('', 'ours', 'MetaApi', 'MetaApi field');
    row('Available cash', f2(funds.availableCash), f2(info.freeMargin), 'freeMargin');
    row('Used margin', f2(funds.utilizedMargin), f2(info.margin), 'margin');
    row('Total balance', f2(funds.totalBalance), f2(info.balance), 'balance');
    row('Unrealized P&L', f2(funds.unrealizedPnl), f2(n(info.equity) - n(info.balance)), 'equity - balance');
    console.log(`\n  Cross-check: freeMargin + margin = ${f2(n(info.freeMargin) + n(info.margin))}  vs equity ${f2(info.equity)}`);
    // Leverage is the usual culprit when the app and the web screen disagree on
    // margin: the required margin is notional/leverage, so an account MetaApi
    // still believes is 1:500 reserves 4x what a 1:2000 account does for the
    // very same lot. Nothing on our side can cause that — print it plainly.
    console.log(`  Leverage MetaApi reports: 1:${info.leverage || '?'}   (margin = notional / leverage)`);

    // "Trade is disabled" has two completely different causes and the fix for
    // one does nothing for the other: the ACCOUNT can be barred from trading
    // (read-only/investor access, or the broker disabling it), or the SYMBOL
    // can be — disabled, close-only, or one-way — while the account is fine.
    // Print both so the answer is not a guess.
    console.log(`\n  Account tradeAllowed: ${info.tradeAllowed}   investorMode: ${info.investorMode}`);
    // Defaults to what this account actually trades; MT_PROBE_SYMBOLS overrides.
    const probeSymbols = [...new Set(
      String(process.env.MT_PROBE_SYMBOLS || 'EURUSD,BTCUSD,XAUUSD').split(',').map((x) => x.trim()).filter(Boolean),
    )];
    for (const sym of probeSymbols) {
      const mtSym = m.toMtSymbol(sym);
      try {
        const spec = await client.symbolSpecification(accountId, mtSym);
        const mode = (spec && spec.tradeMode) || '(not reported)';
        const ok = /FULL/i.test(String(mode));
        console.log(`    ${mtSym.padEnd(10)} tradeMode ${String(mode).padEnd(28)} ${ok ? 'tradable' : '← THIS is what blocks the order'}`
          + (spec && spec.minVolume != null ? `  minVol ${spec.minVolume} step ${spec.volumeStep} maxVol ${spec.maxVolume}` : ''));
      } catch (err) {
        console.log(`    ${mtSym.padEnd(10)} specification failed: ${err.code || ''} ${err.message}`);
      }
    }

    let positions = [];
    try {
      positions = await client.positions(accountId);
    } catch (err) {
      console.log(`  positions failed: ${err.code || ''} ${err.message}`);
    }

    console.log(`\n  POSITIONS — MetaApi reports ${positions.length}:`);
    let grossProfit = 0;
    let netPnl = 0;
    for (const p of positions) {
      const mapped = m.toPosition(p);
      grossProfit += n(p.profit);
      netPnl += n(mapped.pnl);
      console.log(`    ${String(p.symbol).padEnd(10)} ${String(p.type).padEnd(18)} vol ${String(p.volume).padEnd(6)}`
        + ` open ${p.openPrice}  now ${p.currentPrice}`
        + `  profit ${f2(p.profit)}  swap ${f2(p.swap)}  commission ${f2(p.commission)}`
        + `  → our P&L ${f2(mapped.pnl)}`);
    }
    console.log(`\n  Gross profit (what the MT app's position row shows): ${f2(grossProfit)}`);
    console.log(`  Net P&L      (swap + commission included): ${f2(netPnl)}`);

    // The same call the Portfolio screen makes, right now. Printing both sides
    // here is the point: comparing a terminal snapshot against a browser tab
    // read half a minute later can only ever be inconclusive, because the
    // price moves between them.
    try {
      const portfolio = require('../src/services/broker/brokerPortfolio.service');
      const s = await portfolio.summary({ userId: user._id, broker: conn.broker, force: true });
      console.log('\n  WHAT OUR API RETURNS (GET /broker/portfolio/summary), this second:');
      for (const p of s.positions || []) {
        console.log(`    ${String(p.symbol).padEnd(10)} qty ${String(p.qty).padEnd(6)} avg ${p.averagePrice}  ltp ${p.lastPrice}  P&L ${f2(p.pnl)}`);
      }
      console.log(`    totals.totalPnl ${f2(s.totals && s.totals.totalPnl)}   free ${f2(s.funds && s.funds.availableCash)}   margin ${f2(s.funds && s.funds.utilizedMargin)}`);
      const apiPnl = (s.positions || []).reduce((sum, x) => sum + n(x.pnl), 0);
      const drift = apiPnl - netPnl;
      console.log(`\n  Our API vs the broker's own figure: ${f2(apiPnl)} vs ${f2(netPnl)}`
        + `  →  ${Math.abs(drift) < 0.005 ? 'IDENTICAL — nothing on our side is deriving it' : `DRIFT ${f2(drift)} — that is ours to fix`}`);
    } catch (err) {
      console.log(`\n  Could not read our own API view: ${err.message}`);
    }

    // A pip is worth (contract size x 0.0001). On 0.01 lot of a USD-quoted FX
    // pair that is 10 cents — so "the two screens differ by about 0.10" is one
    // pip, i.e. a few seconds of price movement, not a discrepancy.
    const pipValue = positions.length
      ? Math.abs(n(positions[0].volume) * 100000 * 0.0001)
      : 0;
    if (pipValue) {
      console.log(`\n  Scale check: 1 pip on ${positions[0].symbol} ${positions[0].volume} lot = ${f2(pipValue)}.`);
      console.log('  Two screens read even seconds apart will differ by about that much.');
    }
  }

  try { await brokers.shutdown(); } catch (_) { /* best effort */ }
  await mongoose.disconnect();
})().catch((e) => { console.error(e); process.exit(1); });
