/**
 * marketNews.service.js — live "Stocks in news today" for the Explore strip.
 *
 * Yahoo's per-symbol news is useless for NSE tickers (it returns generic global
 * trending headlines), so we pull real, relevant INDIAN market news from public
 * RSS feeds (Moneycontrol + Economic Times — no API key). Each headline is
 * best-effort matched to a catalog instrument so the card can show that stock's
 * logo + live change; unmatched headlines still render as market-news cards.
 *
 * Cached per market (news moves slowly) so a page load never hits the feeds.
 */
const Instrument = require('../models/Instrument');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const TTL = Number(process.env.MARKET_NEWS_TTL_MS) || 10 * 60 * 1000;

const FEEDS = {
  INDIA: [
    'https://www.moneycontrol.com/rss/latestnews.xml',
    'https://www.moneycontrol.com/rss/results.xml',
    'https://www.moneycontrol.com/rss/marketreports.xml',
    'https://economictimes.indiatimes.com/markets/stocks/rssfeeds/2146842.cms',
  ],
};

// hostname → display source name.
const SOURCE_NAME = [
  [/moneycontrol\.com/i, 'Moneycontrol'],
  [/indiatimes\.com/i, 'Economic Times'],
  [/business-standard/i, 'Business Standard'],
  [/livemint\.com/i, 'Mint'],
];

const _cache = new Map(); // market -> { at, data }

function _decode(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function _parseItems(xml) {
  const items = [];
  const re = /<item[\s\S]*?<\/item>/g;
  const blocks = String(xml || '').match(re) || [];
  for (const block of blocks) {
    const pick = (tag) => {
      const t = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i'));
      return t ? _decode(t[1]) : null;
    };
    const title = pick('title');
    const link = pick('link');
    const pub = pick('pubDate') || pick('dc:date');
    const d = pub ? new Date(pub) : null;
    if (title && link) items.push({ title, link, publishedAt: d && !Number.isNaN(d.getTime()) ? d.toISOString() : null });
  }
  return items;
}

async function _fetchFeed(url) {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return [];
    return _parseItems(await r.text());
  } catch (_) { return []; }
}

function _sourceName(link) {
  try {
    const host = new URL(link).hostname;
    for (const [re, name] of SOURCE_NAME) if (re.test(host)) return name;
    return host.replace(/^www\./, '');
  } catch (_) { return null; }
}

// Build best-effort matchers from the catalog: symbol + name tokens.
async function _matchers(market) {
  const IND = ['NSE', 'BSE', 'NFO', 'BFO', 'MCX', 'NCDEX'];
  const filter = market === 'INDIA' ? { exchange: { $in: IND } } : {};
  const insts = await Instrument.find({ isActive: true, ...filter })
    .select('symbol name logoUrl exchange').lean();
  return insts.map((i) => {
    const name = String(i.name || '').toLowerCase()
      // strip generic suffixes so "Tata Motors Ltd" matches "Tata Motors".
      .replace(/\b(ltd|limited|industries|india|corporation|corp|company|co)\b/g, '')
      .replace(/\s+/g, ' ').trim();
    const tokens = [String(i.symbol).toLowerCase(), name].filter((t) => t && t.length >= 4);
    return { inst: i, tokens };
  }).sort((a, b) => (b.tokens[1] || '').length - (a.tokens[1] || '').length); // longer names first (fewer false hits)
}

function _matchStock(headline, matchers) {
  const h = ` ${headline.toLowerCase()} `;
  for (const m of matchers) {
    for (const t of m.tokens) {
      // word-boundary-ish contains to avoid matching inside other words.
      if (h.includes(` ${t} `) || h.includes(` ${t},`) || h.includes(` ${t};`) || h.includes(`${t}'s`)) return m.inst;
    }
  }
  return null;
}

/**
 * @param {object} opts { market: 'INDIA', limit: number }
 * @returns {Promise<Array>} news cards, stock-matched items first, newest-first.
 */
async function getMarketNews({ market = 'INDIA', limit = 8 } = {}) {
  const mk = String(market).toUpperCase();
  const cached = _cache.get(mk);
  if (cached && (Date.now() - cached.at) < TTL) return cached.data.slice(0, limit);

  const feeds = FEEDS[mk] || FEEDS.INDIA;
  const lists = await Promise.all(feeds.map(_fetchFeed));
  let items = lists.flat();

  // Dedupe by title; newest first.
  const seen = new Set();
  items = items.filter((it) => {
    const k = it.title.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }).sort((a, b) => new Date(b.publishedAt || 0) - new Date(a.publishedAt || 0));

  const matchers = await _matchers(mk).catch(() => []);
  const cards = items.slice(0, 40).map((it) => {
    const inst = _matchStock(it.title, matchers);
    return {
      headline: it.title,
      url: it.link,
      publishedAt: it.publishedAt,
      source: _sourceName(it.link),
      symbol: inst ? inst.symbol : null,
      name: inst ? (inst.name || inst.symbol) : null,
      logoUrl: inst ? (inst.logoUrl || null) : null,
      exchange: inst ? inst.exchange : null,
    };
  });

  // Stock-matched cards first (they carry a logo + change), then the rest —
  // both already newest-first — so the strip reads like "stocks in news".
  const ordered = [...cards.filter((c) => c.symbol), ...cards.filter((c) => !c.symbol)];
  _cache.set(mk, { at: Date.now(), data: ordered });
  return ordered.slice(0, limit);
}

module.exports = { getMarketNews };
