/**
 * upstoxFeed.js — FREE real-time-ish live prices for Indian instruments via the
 * Upstox Market-Quote API. Upstox does NOT charge for market data (unlike Dhan's
 * paid Data API), so this gives real exchange prices for ₹0 — at the cost of a
 * DAILY access token (Upstox tokens expire ~03:30 IST every day; regenerate &
 * update UPSTOX_ACCESS_TOKEN, then restart / it picks up on next poll).
 *
 * Coverage (mirrors yahooFeed):
 *   NSE/BSE equity      → real LTP via instrument key  NSE_EQ|<ISIN>
 *   Index underlyings   → real LTP                     NSE_INDEX|Nifty 50 …
 *   Futures             → underlying-spot proxy
 *   Options             → intrinsic value (floored)
 * (Real F&O contract prices need Upstox's own instrument tokens — a separate
 *  master-file mapping — so derivatives use the spot-proxy for now.)
 *
 * Equity keys use the ISIN imported from Dhan's scrip master (Instrument.isin),
 * so run the importer/sync once after adding ISIN before enabling this feed.
 *
 * Enabled when INDIAN_FEED=upstox.
 *
 * Env:
 *   INDIAN_FEED=upstox
 *   UPSTOX_ACCESS_TOKEN=...     (daily OAuth token)
 *   UPSTOX_POLL_MS=1500
 */
const Instrument = require('../models/Instrument');
const { updateCandlesForTrade } = require('./candleService');

const BASE = 'https://api.upstox.com';
const POLL_MS = Number(process.env.UPSTOX_POLL_MS) || 1500;
const TIMEOUT_MS = Number(process.env.UPSTOX_TIMEOUT_MS) || 7000;
const CHUNK = 500; // Upstox LTP accepts up to ~500 instrument keys / request

// Underlying → Upstox index instrument_key.
const INDEX_UP = {
  NIFTY: 'NSE_INDEX|Nifty 50', 'NIFTY 50': 'NSE_INDEX|Nifty 50',
  BANKNIFTY: 'NSE_INDEX|Nifty Bank', 'NIFTY BANK': 'NSE_INDEX|Nifty Bank',
  FINNIFTY: 'NSE_INDEX|Nifty Fin Service', 'NIFTY FIN SERVICE': 'NSE_INDEX|Nifty Fin Service',
  MIDCPNIFTY: 'NSE_INDEX|Nifty Midcap 50',
  SENSEX: 'BSE_INDEX|SENSEX',
};

let broadcaster = null;
let active = false;
let _timer = null;

const setBroadcaster = (b) => { broadcaster = b; };

function _enabled() {
  return (process.env.INDIAN_FEED || '').toLowerCase() === 'upstox';
}
const _tokenPresent = () => !!process.env.UPSTOX_ACCESS_TOKEN;

// Upstox instrument key for an instrument's underlying spot.
function spotKeyFor(inst, isinBySym) {
  if (inst.segment === 'EQ') {
    if (!inst.isin) return null;
    return `${inst.exchange === 'BSE' ? 'BSE_EQ' : 'NSE_EQ'}|${inst.isin}`;
  }
  const u = String(inst.underlying || '').toUpperCase();
  if (!u) return null;
  if (INDEX_UP[u]) return INDEX_UP[u];
  const isin = isinBySym && isinBySym.get(u); // stock-derivative underlying
  return isin ? `NSE_EQ|${isin}` : null;
}

// Live key + how to read its price. 'direct' = the key IS this instrument's own
// contract (EQ via ISIN, or an F&O contract mapped to its Upstox key) → use the
// price as-is. 'spot' = underlying spot for an F&O without a mapped key →
// priceFor() derives a proxy (FUT) / intrinsic (OPT).
function feedKeyFor(inst, isinBySym) {
  if (inst.segment === 'EQ') {
    const k = spotKeyFor(inst, isinBySym);
    return k ? { key: k, mode: 'direct' } : { key: null };
  }
  if (inst.upstoxKey) return { key: inst.upstoxKey, mode: 'direct' }; // real F&O premium
  const k = spotKeyFor(inst, isinBySym);
  return k ? { key: k, mode: 'spot' } : { key: null };
}

// Derive an instrument's price from its underlying spot (same rules as yahooFeed).
function priceFor(inst, spot) {
  if (spot == null) return null;
  if (inst.segment === 'OPT') {
    const k = Number(inst.strike) || 0;
    const intr = inst.optionType === 'PE' ? Math.max(0, k - spot) : Math.max(0, spot - k);
    return Math.max(intr, Number(inst.tickSize) || 0.05);
  }
  return spot; // EQ + FUT(proxy) + index
}

// Fetch LTP for a list of instrument keys → Map(key → price).
async function _ltp(keys) {
  const out = new Map();
  for (let i = 0; i < keys.length; i += CHUNK) {
    const chunk = keys.slice(i, i + CHUNK);
    const url = `${BASE}/v2/market-quote/ltp?instrument_key=${encodeURIComponent(chunk.join(','))}`;
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${process.env.UPSTOX_ACCESS_TOKEN}`, Accept: 'application/json' },
        signal: ctl.signal,
      });
      if (res.status === 401) throw new Error('401 — UPSTOX_ACCESS_TOKEN expired/invalid (regenerate daily token)');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = await res.json();
      const data = (j && j.data) || {};
      for (const v of Object.values(data)) {
        const k = v && v.instrument_token;            // echoes the key we sent
        const px = v && (v.last_price != null ? v.last_price : v.ltp);
        if (k && px != null) out.set(k, Number(px));
      }
    } finally { clearTimeout(t); }
  }
  return out;
}

// Bounded-concurrency map (keeps candle writes from running all-at-once).
async function _mapPool(items, n, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const idx = i++; await fn(items[idx]); }
  });
  await Promise.all(workers);
}

async function _pollOnce() {
  const insts = await Instrument.find({
    exchange: { $in: ['NSE', 'BSE', 'NFO', 'BFO', 'MCX'] }, isActive: true, marketDataEnabled: { $ne: false },
  }).select('_id symbol exchange segment underlying strike optionType isin upstoxKey pricePrecision tickSize lastPrice').lean();
  if (!insts.length) return;

  const isinBySym = new Map();
  for (const i of insts) if (i.segment === 'EQ' && i.isin) isinBySym.set(i.symbol, i.isin);

  const keyFor = new Map();
  const uniq = new Set();
  for (const i of insts) {
    const m = feedKeyFor(i, isinBySym);
    keyFor.set(String(i._id), m);
    if (m.key) uniq.add(m.key);
  }
  if (!uniq.size) return;

  const priceByKey = await _ltp([...uniq]);

  // Only touch instruments whose price actually CHANGED — bulk-write the price
  // updates (one op, not ~6k sequential writes), then candle + broadcast for the
  // changed ones. Most options' intrinsic is stable → skipped → cycle stays fast.
  const now = new Date();
  const bulk = [];
  const changed = [];
  for (const i of insts) {
    const m = keyFor.get(String(i._id));
    const raw = m && m.key ? priceByKey.get(m.key) : null;
    // direct = real contract/equity price as-is; spot = derive proxy/intrinsic.
    const px = raw == null ? null : (m.mode === 'direct' ? raw : priceFor(i, raw));
    if (px == null) continue;
    const priceStr = Number(px).toFixed(i.pricePrecision || 2);
    if (priceStr === String(i.lastPrice)) {
      // Price unchanged — still stamp feedUpdatedAt. This poller skips the write
      // when nothing moved, but "no write" is indistinguishable from "feed is
      // dead", and the trade guard reads feedUpdatedAt to tell them apart. A
      // flat-but-live symbol must prove it is live; whether it is MOVING is a
      // separate question, answered by how long ago lastChangeAt was — which
      // is deliberately NOT stamped here, because nothing moved.
      bulk.push({ updateOne: { filter: { _id: i._id }, update: { $set: { feedUpdatedAt: now } } } });
      continue;
    }
    // Aggregation-pipeline update so the previous tick is shifted server-side,
    // matching priceTick.service.applyTick() (bulkWrite cannot call it directly).
    bulk.push({
      updateOne: {
        filter: { _id: i._id },
        update: [{
          $set: {
            prevPrice: '$lastPrice',
            prevPriceUpdatedAt: '$lastPriceUpdatedAt',
            // Reached only when the price differs (the branch above returns
            // otherwise), so this is unconditional here where applyTick has
            // to test for it.
            lastChangeAt: now,
            lastPrice: priceStr,
            lastPriceUpdatedAt: now,
            feedUpdatedAt: now,
          },
        }],
      },
    });
    changed.push([i, priceStr]);
  }
  if (!bulk.length) return;
  for (let b = 0; b < bulk.length; b += 1000) await Instrument.bulkWrite(bulk.slice(b, b + 1000), { ordered: false });
  // Candle writes are the per-cycle bottleneck (one DB upsert each) — run them
  // with bounded concurrency instead of sequentially so the cycle stays snappy.
  await _mapPool(changed, 12, async ([i, priceStr]) => {
    // Options get candles for INTRADAY timeframes only (1m/5m/15m) — they're
    // short-lived and there are ~thousands, so writing all 8 ×each contract
    // overloads a small box. Equities/futures keep the full timeframe set.
    const tfs = i.segment === 'OPT' ? ['1m', '5m', '15m'] : undefined;
    try { await updateCandlesForTrade({ symbol: i.symbol, price: priceStr, quantity: '0', ts: Date.now(), timeframes: tfs }); } catch (_) { /* */ }
    if (broadcaster) broadcaster.publish(`ticker:${i.symbol}`, { lastPrice: priceStr, ts: Date.now(), source: 'UPSTOX' });
  });
  try { require('./feedOrchestrator').recordTick('UPSTOX'); } catch (_) {}
}

/* ── Contract keys (F&O + MCX) ──────────────────────────────────────────
 * A futures/option contract is priced as itself only once it carries its
 * Upstox instrument_key (upstoxFnoMap). Without one, an index/stock future
 * falls back to the spot proxy — and an MCX commodity future has no spot at
 * all, so it sat at 0 with an empty chart.
 *
 * The worker maps keys once a day, but only 07:00–10:00 IST and only after a
 * successful Dhan instrument sync — a restart after 10:00, or a failed sync,
 * left every contract unmapped for the day. The feed now maps on its own:
 * shortly after it starts, every MAP_EVERY_MS (series roll), and within the
 * hour whenever an active future has no key.
 */
const MAP_EVERY_MS = 6 * 60 * 60 * 1000;
const MAP_RETRY_MS = 60 * 60 * 1000;
let _lastMapAt = 0;
let _mapping = null;

const _unmappedFuturesFilter = () => ({
  segment: 'FUT',
  exchange: { $in: ['NFO', 'BFO', 'MCX'] },
  isActive: true,
  $or: [{ upstoxKey: null }, { upstoxKey: { $exists: false } }, { upstoxKey: '' }],
});

async function _ensureMapped({ force = false, now = Date.now() } = {}) {
  if (_mapping) return _mapping;
  const since = now - _lastMapAt;
  if (!force && since < MAP_EVERY_MS) {
    if (since < MAP_RETRY_MS) return null;
    const unmapped = await Instrument.countDocuments(_unmappedFuturesFilter());
    if (!unmapped) return null;
  }
  _lastMapAt = now;
  _mapping = (async () => {
    try {
      const m = await require('./upstoxFnoMap').mapFnoKeys();
      console.log(`[Upstox] F&O/MCX keys: matched ${m.matched}/${m.fno} (updated ${m.updated})`);
      return m;
    } catch (e) {
      console.error('[Upstox] F&O/MCX key map failed:', e.message);
      return null;
    } finally {
      _mapping = null;
    }
  })();
  return _mapping;
}

/* ── Off-hours seed ───────────────────────────────────────────────────────
 * The poll runs only in session, so a contract that never traded while the
 * feed was up (a fresh MCX import, a Saturday restart) shows 0 and no chart
 * until the next session. Out of session, every SEED_EVERY_MS, instruments
 * still at 0 get their last traded price from Upstox (it answers with the
 * last price when the market is shut). Price only: no candle (the session is
 * closed) and no feedUpdatedAt/lastChangeAt (it is not a live tick, so the
 * staleness guard keeps treating it as not live until the session opens).
 */
const SEED_EVERY_MS = 10 * 60 * 1000;
let _lastSeedAt = 0;

async function _seedUnpriced({ now = Date.now() } = {}) {
  _lastSeedAt = now;
  const unpriced = await Instrument.find({
    exchange: { $in: ['NSE', 'BSE', 'NFO', 'BFO', 'MCX'] },
    isActive: true,
    marketDataEnabled: { $ne: false },
    $or: [{ lastPrice: null }, { lastPrice: { $exists: false } }, { lastPrice: { $in: ['0', '0.00', ''] } }],
  }).select('_id symbol exchange segment underlying strike optionType isin upstoxKey pricePrecision tickSize').lean();
  if (!unpriced.length) return 0;

  // Equity ISINs for stock-future underlyings come from the priced rows too.
  const eq = await Instrument.find({ segment: 'EQ', isActive: true, isin: { $ne: null } }).select('symbol isin').lean();
  const isinBySym = new Map(eq.map((i) => [i.symbol, i.isin]));
  const keyFor = new Map();
  const uniq = new Set();
  for (const i of unpriced) {
    const m = feedKeyFor(i, isinBySym);
    keyFor.set(String(i._id), m);
    if (m.key) uniq.add(m.key);
  }
  if (!uniq.size) return 0;
  const priceByKey = await _ltp([...uniq]);
  const at = new Date(now);
  const ops = [];
  for (const i of unpriced) {
    const m = keyFor.get(String(i._id));
    const rawPx = m && m.key ? priceByKey.get(m.key) : null;
    const px = rawPx == null ? null : (m.mode === 'direct' ? rawPx : priceFor(i, rawPx));
    if (px == null || !(Number(px) > 0)) continue;
    ops.push({ updateOne: { filter: { _id: i._id }, update: { $set: { lastPrice: Number(px).toFixed(i.pricePrecision || 2), lastPriceUpdatedAt: at } } } });
  }
  if (ops.length) {
    await Instrument.bulkWrite(ops, { ordered: false });
    console.log(`[Upstox] off-hours: last price for ${ops.length} unpriced instrument(s)`);
  }
  return ops.length;
}

async function _loop() {
  if (!active) return;
  _ensureMapped().catch(() => {});
  let open = true;
  // Poll while EITHER NSE (09:15–15:30) or MCX (09:00–23:30) is open, so MCX
  // commodity futures keep pricing through their evening session — not just
  // during NSE hours. _pollOnce covers both exchanges in one query.
  try {
    const mh = require('./marketHours');
    open = mh.isExchangeOpen('NSE') || mh.isExchangeOpen('MCX');
  } catch (_) { /* default open */ }
  if (open) {
    try {
      await _pollOnce();
      try { require('./feedOrchestrator').recordConnection('UPSTOX', true); } catch (_) {}
    } catch (e) {
      console.error('[Upstox] poll error:', e.message);
      try { require('./feedOrchestrator').recordError('UPSTOX', e); } catch (_) {}
    }
  } else if (Date.now() - _lastSeedAt >= SEED_EVERY_MS) {
    try {
      // Keys first, so a just-mapped MCX future is seeded as itself.
      if (_mapping) await _mapping;
      await _seedUnpriced();
    } catch (e) {
      console.error('[Upstox] off-hours seed error:', e.message);
    }
  }
  _timer = setTimeout(_loop, open ? POLL_MS : 60000);
}

const start = () => {
  if (!_enabled()) return; // only when INDIAN_FEED=upstox
  if (!_tokenPresent()) {
    console.log('[Upstox] INDIAN_FEED=upstox but no UPSTOX_ACCESS_TOKEN — Indian feed disabled (set the daily token).');
    return;
  }
  if (active) return;
  active = true;
  console.log(`[Upstox] starting FREE real-time Indian feed (poll ${POLL_MS}ms, NSE+MCX session-gated)`);
  // Contract keys straight away — not only in the worker's morning window.
  _ensureMapped({ force: true }).catch(() => {});
  _loop().catch((e) => console.error('[Upstox] start error:', e.message));
};

const stop = () => { active = false; if (_timer) { clearTimeout(_timer); _timer = null; } };

module.exports = {
  start, stop, setBroadcaster, isActive: () => active, _enabled, spotKeyFor, priceFor,
  // test seams
  _ensureMapped, _seedUnpriced, _reset: () => { _lastMapAt = 0; _mapping = null; _lastSeedAt = 0; },
};
