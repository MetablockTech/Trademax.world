/**
 * fix-feed-tags.js — point every instrument's price feed at a source that
 * actually works, for FREE. Data-driven, so it needs no hand-edited symbol
 * list: it reads the catalog and tags each instrument by rule. Run on the
 * SERVER after seeding/importing instruments, or any time prices go stale.
 *
 *   docker compose exec backend node scripts/fix-feed-tags.js --dry   # preview only
 *   docker compose exec backend node scripts/fix-feed-tags.js          # apply
 *   docker compose exec -e CRYPTO_FEED=yahoo backend node scripts/fix-feed-tags.js
 *
 * Rules (all free — no paid key needed):
 *   Indian cash equity (EQ, NSE/BSE)          → YAHOO  <SYM>.NS / .BO   (always-on)
 *   Indian index spots                        → YAHOO  ^NSEI, ^NSEBANK, …
 *   Global indices / commodities / US stocks  → YAHOO  (^NDX, CL=F, GC=F, AAPL …) via MAP
 *   Forex (category FOREX)                    → FINNHUB up to 30; overflow → YAHOO <SYM>=X
 *   Crypto (category CRYPTO)                   → BINANCE (default; use CRYPTO_FEED=yahoo
 *                                               when Binance WS is geo-blocked, e.g. India)
 *   F&O (OPT/FUT)                             → left alone (Yahoo has no NSE premiums;
 *                                               real premiums come from scripts/map-upstox-fno.js)
 *
 * Idempotent. Prints the BEFORE provider of every changed row (your rollback
 * record) + a before/after distribution. After it runs:
 *   docker compose restart backend   # wait ~2 min, then re-check freshness
 */
require('dotenv').config();
const mongoose = require('mongoose');

const DRY = process.argv.includes('--dry') || process.argv.includes('--dry-run');
const CRYPTO_FEED = String(process.env.CRYPTO_FEED || 'binance').toLowerCase(); // binance | yahoo
const FINNHUB_CAP = Number(process.env.FINNHUB_CAP) || 30; // free-tier symbol cap

// Named global instruments → Yahoo ticker (extend as your catalog grows).
const GLOBAL_MAP = {
  // Indices
  NAS100: '^NDX', USTEC: '^NDX', US30: '^DJI', DJ30: '^DJI', SPX500: '^GSPC', US500: '^GSPC',
  UK100: '^FTSE', GER40: '^GDAXI', GER30: '^GDAXI', JPN225: '^N225', FRA40: '^FCHI',
  AUS200: '^AXJO', HK50: '^HSI', EU50: '^STOXX50E', ESP35: '^IBEX', SWI20: '^SSMI',
  // Commodities
  USOIL: 'CL=F', WTI: 'CL=F', UKOIL: 'BZ=F', BRENT: 'BZ=F', NATGAS: 'NG=F', XNGUSD: 'NG=F',
  XAUUSD: 'GC=F', GOLD: 'GC=F', XAGUSD: 'SI=F', SILVER: 'SI=F', XPTUSD: 'PL=F', XPDUSD: 'PA=F', COPPER: 'HG=F',
};

// Indian index spots → Yahoo ticker.
const INDIA_INDEX = {
  NIFTY: '^NSEI', NIFTY50: '^NSEI', 'NIFTY 50': '^NSEI',
  BANKNIFTY: '^NSEBANK', 'NIFTY BANK': '^NSEBANK',
  FINNIFTY: '^CNXFIN', MIDCPNIFTY: '^NSEMDCP50', SENSEX: '^BSESN',
};

const IND_EX = ['NSE', 'BSE'];

// Decide the target (provider, feedSym) for one instrument, or null to skip.
function target(i, forexKeptSoFar) {
  const sym = String(i.symbol || '').toUpperCase();

  // F&O — never Yahoo (no NSE premiums). Leave whatever the Indian feed does.
  if (i.segment === 'OPT' || i.segment === 'FUT') return null;

  if (INDIA_INDEX[sym]) return { provider: 'YAHOO', feedSym: INDIA_INDEX[sym] };
  if (i.segment === 'EQ' && IND_EX.includes(i.exchange)) {
    return { provider: 'YAHOO', feedSym: `${sym}${i.exchange === 'BSE' ? '.BO' : '.NS'}` };
  }
  if (GLOBAL_MAP[sym]) return { provider: 'YAHOO', feedSym: GLOBAL_MAP[sym] };

  if (i.category === 'CRYPTO') {
    if (CRYPTO_FEED === 'yahoo') {
      const base = (i.baseCurrency || sym.replace(/USDT?$/, '')).toUpperCase();
      return { provider: 'YAHOO', feedSym: `${base}-USD` };
    }
    const b = (i.baseCurrency || sym.replace(/USDT?$/, '')).toUpperCase();
    // Reuse an existing Binance-format symbol (…USDT, no dash); otherwise derive
    // it — never keep a Yahoo-format ticker (BTC-USD) when moving to Binance.
    const ex = String(i.externalFeedSymbol || '');
    const binSym = /usdt?$/i.test(ex) && !ex.includes('-') ? ex : `${b}USDT`;
    return { provider: 'BINANCE', feedSym: binSym };
  }

  if (i.category === 'FOREX') {
    // Keep the first FINNHUB_CAP forex on Finnhub (real-time), overflow to Yahoo.
    if (forexKeptSoFar.n < FINNHUB_CAP) {
      forexKeptSoFar.n += 1;
      return { provider: 'FINNHUB', feedSym: i.externalFeedSymbol || sym };
    }
    return { provider: 'YAHOO', feedSym: `${sym}=X` };
  }

  // Global index/commodity/stock not in the map → best-effort Yahoo by symbol
  // (US stocks use the plain ticker). Skip if it looks like an Indian symbol.
  if (i.category === 'INDEX' || i.category === 'COMMODITY') return null; // add to GLOBAL_MAP
  if (i.category === 'STOCK') return { provider: 'YAHOO', feedSym: sym };
  return null;
}

async function dist(c) {
  const r = await c.aggregate([{ $match: { isActive: true } }, { $group: { _id: '$externalProvider', n: { $sum: 1 } } }, { $sort: { n: -1 } }]).toArray();
  return r.map((x) => `${(x._id || '(none)')}=${x.n}`).join('  ');
}

(async () => {
  const URI = process.env.MONGODB_URI || process.env.MONGO_URI;
  if (!URI) { console.error('Set MONGODB_URI'); process.exit(1); }
  await mongoose.connect(URI, { serverSelectionTimeoutMS: 8000 });
  const c = mongoose.connection.db.collection('instruments');

  console.log(`mode: ${DRY ? 'DRY-RUN (no writes)' : 'APPLY'} · crypto=${CRYPTO_FEED} · finnhubCap=${FINNHUB_CAP}`);
  console.log('BEFORE:', await dist(c));

  // Forex first (deterministic cap order: by symbol) so the 30 kept are stable.
  const all = await c.find({ isActive: true }).project({ symbol: 1, category: 1, segment: 1, exchange: 1, baseCurrency: 1, externalProvider: 1, externalFeedSymbol: 1 }).sort({ category: 1, symbol: 1 }).toArray();
  const forexKept = { n: 0 };
  let changed = 0;

  for (const i of all) {
    const t = target(i, forexKept);
    if (!t) continue;
    if (i.externalProvider === t.provider && i.externalFeedSymbol === t.feedSym) continue; // already correct
    console.log(`  ${i.symbol.padEnd(14)} [${(i.externalProvider || 'none')}] → ${t.provider} ${t.feedSym}`);
    changed += 1;
    if (!DRY) await c.updateOne({ _id: i._id }, { $set: { externalProvider: t.provider, externalFeedSymbol: t.feedSym } });
  }

  console.log(`\n${DRY ? 'WOULD change' : 'changed'}: ${changed}`);
  if (!DRY) console.log('AFTER: ', await dist(c));
  console.log(DRY ? '\nRe-run without --dry to apply.' : '\nNow: docker compose restart backend  (wait ~2 min, then verify freshness)');
  await mongoose.disconnect();
  process.exit(0);
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
