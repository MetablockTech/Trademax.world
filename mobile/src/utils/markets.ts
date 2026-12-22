import type { Instrument } from '@/types/market';

/**
 * The Markets and F&O screens' decisions, kept pure so each is pinned by a
 * test.
 *
 * Every function takes `MarketRow`s: the instrument (reference data) plus the
 * three live figures the rankings read, taken from the quote book (seeded
 * from the catalog snapshot, then moved by ticks).
 */

export interface MarketRow {
  instrument: Instrument;
  /** Last traded price, as the feed sent it. */
  last: string | null;
  /** 24h change, percent. */
  change: number | null;
  /** 24h volume. */
  volume: number | null;
}

const cat = (r: MarketRow): string => String(r.instrument.category || '').toUpperCase();

/* ── Market split ─────────────────────────────────────────────────────── */

export type MarketId = 'GLOBAL' | 'INDIA' | 'CRYPTO';

/**
 * Indian cash and derivative instruments carry an Indian exchange; the
 * 24/7 internal-engine instruments (crypto, forex, global indices,
 * commodities) carry none. One field splits the surfaces (Explore.jsx).
 */
const INDIAN_EXCHANGES = new Set(['NSE', 'BSE', 'NFO', 'BFO', 'MCX', 'NCDEX']);

export const isIndian = (i: Pick<Instrument, 'exchange'>): boolean =>
  INDIAN_EXCHANGES.has(String(i.exchange ?? '').toUpperCase());

export const marketSlice = (rows: readonly MarketRow[], market: MarketId): MarketRow[] => {
  if (market === 'INDIA') return rows.filter((r) => isIndian(r.instrument));
  // Crypto is a slice of the global catalog, chosen by asset class.
  if (market === 'CRYPTO') return rows.filter((r) => cat(r) === 'CRYPTO');
  return rows.filter((r) => !isIndian(r.instrument));
};

/** MARKET_COPY — each surface's title, subtitle and movers filter. */
export const MARKET_COPY: Record<MarketId, {
  label: string;
  title: string;
  subtitle: string;
  mostTraded: string;
  movers: string;
  categories: { key: string; label: string }[];
}> = {
  GLOBAL: {
    label: 'Global',
    title: 'Global Markets',
    subtitle: 'Crypto, forex, commodities & global indices — trading around the clock.',
    mostTraded: 'Top liquidity across global markets today',
    movers: 'Top global names by performance over the last 24h.',
    categories: [
      { key: 'FOREX', label: 'Forex' },
      { key: 'CRYPTO', label: 'Crypto' },
      { key: 'COMMODITY', label: 'Commodities' },
      { key: 'INDEX', label: 'Indices' },
      { key: 'STOCK', label: 'Stocks' },
    ],
  },
  INDIA: {
    label: 'India',
    title: 'Indian Markets',
    subtitle: 'NSE & BSE stocks, indices and F&O — routed to your own broker account.',
    mostTraded: 'Top liquidity across Indian markets today',
    movers: 'Top Indian names by performance today.',
    categories: [
      { key: 'STOCK', label: 'Stocks' },
      { key: 'INDEX', label: 'Indices' },
      { key: 'COMMODITY', label: 'Commodities' },
    ],
  },
  CRYPTO: {
    label: 'Crypto',
    title: 'Crypto',
    subtitle: 'Bitcoin, Ethereum and major altcoins — trading 24/7, no market hours.',
    mostTraded: 'Top liquidity across crypto today',
    movers: 'Top crypto names by performance over the last 24h.',
    // Every row is crypto already; a one-choice filter is hidden.
    categories: [],
  },
};

/* ── Most traded, movers ──────────────────────────────────────────────── */

/** By 24h volume, then by the size of the move; top five. */
export const mostTraded = (rows: readonly MarketRow[], n = 5): MarketRow[] =>
  [...rows]
    .sort((a, b) => {
      const va = a.volume ?? 0;
      const vb = b.volume ?? 0;
      if (vb !== va) return vb - va;
      return Math.abs(b.change ?? 0) - Math.abs(a.change ?? 0);
    })
    .slice(0, n);

export type MoverTab = 'Gainers' | 'Losers' | 'Most Active' | 'Trending';
export const MOVER_TABS: readonly MoverTab[] = ['Gainers', 'Losers', 'Most Active', 'Trending'];

/**
 * The movers list (Explore.jsx `movers`): the market's rows narrowed by the
 * chosen sector and asset classes, sorted by the tab, top eight. A row with
 * no change sorts last on Gainers and Losers alike.
 */
export const movers = (
  rows: readonly MarketRow[],
  tab: MoverTab,
  opts: { sector?: SectorDef | null; categories?: readonly string[] } = {},
  n = 8,
): MarketRow[] => {
  let pool = [...rows];
  if (opts.sector) pool = pool.filter((r) => opts.sector!.match(r));
  if (opts.categories?.length) pool = pool.filter((r) => opts.categories!.includes(cat(r)));
  const ch = (r: MarketRow, missing: number): number => (r.change !== null && Number.isFinite(r.change) && r.change !== 0 ? r.change : missing);
  const sorters: Record<MoverTab, (a: MarketRow, b: MarketRow) => number> = {
    Gainers: (a, b) => ch(b, -Infinity) - ch(a, -Infinity),
    Losers: (a, b) => ch(a, Infinity) - ch(b, Infinity),
    'Most Active': (a, b) => (b.volume ?? 0) - (a.volume ?? 0),
    Trending: (a, b) => Math.abs(b.change ?? 0) - Math.abs(a.change ?? 0),
  };
  return pool.sort(sorters[tab]).slice(0, n);
};

/* ── Sectors ──────────────────────────────────────────────────────────── */

export interface SectorDef {
  key: string;
  label: string;
  match: (r: MarketRow) => boolean;
}

const MAJOR_CCY = new Set(['EUR', 'GBP', 'USD', 'JPY', 'CHF', 'AUD', 'NZD', 'CAD']);

/** SECTOR_DEFS — the five real categories and two refinements. */
export const SECTOR_DEFS: readonly SectorDef[] = [
  { key: 'crypto', label: 'Crypto', match: (r) => cat(r) === 'CRYPTO' },
  { key: 'forex', label: 'Forex', match: (r) => cat(r) === 'FOREX' },
  {
    key: 'majors',
    label: 'Forex Majors',
    match: (r) =>
      cat(r) === 'FOREX'
      && MAJOR_CCY.has(String(r.instrument.baseCurrency || '').toUpperCase())
      && MAJOR_CCY.has(String(r.instrument.quoteCurrency || '').toUpperCase()),
  },
  { key: 'comm', label: 'Commodities', match: (r) => cat(r) === 'COMMODITY' },
  {
    key: 'gold',
    label: 'Precious Metals',
    match: (r) => cat(r) === 'COMMODITY' && ['XAU', 'XAG'].includes(String(r.instrument.baseCurrency || '').toUpperCase()),
  },
  { key: 'indices', label: 'Indices', match: (r) => cat(r) === 'INDEX' },
  { key: 'stocks', label: 'Stocks', match: (r) => cat(r) === 'STOCK' },
];

export interface SectorStat {
  def: SectorDef;
  count: number;
  /** Mean 24h change of its rows that have one. */
  perf: number;
  gainers: number;
  losers: number;
  top: MarketRow | null;
}

/** Sectors with at least one row, strongest first. */
export const sectorStats = (rows: readonly MarketRow[]): SectorStat[] =>
  SECTOR_DEFS.map((def): SectorStat | null => {
    const m = rows.filter(def.match);
    if (!m.length) return null;
    const changes = m.map((r) => r.change).filter((c): c is number => c !== null && Number.isFinite(c));
    const perf = changes.length ? changes.reduce((a, b) => a + b, 0) / changes.length : 0;
    return {
      def,
      count: m.length,
      perf,
      gainers: m.filter((r) => (r.change ?? 0) > 0).length,
      losers: m.filter((r) => (r.change ?? 0) < 0).length,
      top: [...m].sort((a, b) => (b.change ?? 0) - (a.change ?? 0))[0] ?? null,
    };
  })
    .filter((s): s is SectorStat => s !== null)
    .sort((a, b) => b.perf - a.perf);

/* ── F&O (FnoHome.jsx) ────────────────────────────────────────────────── */

export const INDEX_UNDERLYINGS = ['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY', 'SENSEX'] as const;
/** The Option insight picker's choices. */
export const INSIGHT_UNDERLYINGS = ['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY'] as const;

const exch = (r: MarketRow): string => String(r.instrument.exchange ?? '').toUpperCase();
const und = (r: MarketRow): string => String(r.instrument.underlying ?? '').toUpperCase();
const expiryMs = (r: MarketRow): number => {
  const t = r.instrument.expiryDate ? new Date(r.instrument.expiryDate).getTime() : 0;
  return Number.isFinite(t) ? t : 0;
};
const isIndexRow = (r: MarketRow): boolean => cat(r).includes('INDEX') || cat(r).includes('INDICES');
/** FnoHome's wider Indian test: an Indian exchange, or priced in rupees. */
const isIndianFno = (r: MarketRow): boolean =>
  ['NSE', 'BSE', 'NFO', 'BFO', 'MCX'].includes(exch(r)) || String(r.instrument.quoteCurrency ?? '').toUpperCase() === 'INR';
const byVolDesc = (a: MarketRow, b: MarketRow): number => (b.volume ?? 0) - (a.volume ?? 0);

export interface FnoGroups {
  topEquity: MarketRow[];
  topCommodity: MarketRow[];
  gainers: MarketRow[];
  losers: MarketRow[];
  indexFutures: MarketRow[];
  stockFutures: MarketRow[];
  commodityFutures: MarketRow[];
}

/** Every grouping FnoHome derives from the catalog. */
export const fnoGroups = (rows: readonly MarketRow[]): FnoGroups => {
  const futures = rows.filter((r) => String(r.instrument.segment ?? '').toUpperCase() === 'FUT');
  const bySym = new Map(rows.map((r) => [r.instrument.symbol, r]));

  const nearest = new Map<string, MarketRow>();
  for (const f of futures) {
    const u = und(f);
    if (!u) continue;
    const cur = nearest.get(u);
    if (!cur || expiryMs(f) < expiryMs(cur)) nearest.set(u, f);
  }
  const isIndexU = (r: MarketRow): boolean => (INDEX_UNDERLYINGS as readonly string[]).includes(und(r));

  const indexCards = INDEX_UNDERLYINGS.map((u) => nearest.get(u)).filter((r): r is MarketRow => !!r);
  const indexFutures = futures.filter(isIndexU).sort((a, b) => expiryMs(a) - expiryMs(b)).slice(0, 10);
  const stockFuturesAll = futures.filter((f) => !isIndexU(f) && exch(f) !== 'MCX');
  const stockFutures = [...stockFuturesAll].sort((a, b) => Math.abs(b.change ?? 0) - Math.abs(a.change ?? 0)).slice(0, 12);

  const commodityNearest = new Map<string, MarketRow>();
  for (const f of futures) {
    if (exch(f) !== 'MCX') continue;
    const u = und(f) || f.instrument.symbol;
    const cur = commodityNearest.get(u);
    if (!cur || expiryMs(f) < expiryMs(cur)) commodityNearest.set(u, f);
  }
  const commodityFutures = [...commodityNearest.values()];

  const indexSpots = rows.filter((r) => isIndexRow(r) && isIndianFno(r));
  const equities = rows.filter((r) => cat(r) === 'STOCK' && isIndianFno(r));
  const commoditySpots = rows.filter((r) => cat(r) === 'COMMODITY');

  const idx = (indexSpots.length ? indexSpots : indexCards).slice(0, 3);
  const eq = [...equities].sort(byVolDesc).slice(0, Math.max(0, 6 - idx.length));
  const topEquityRaw = [...idx, ...eq];
  const topEquity = topEquityRaw.length ? topEquityRaw : stockFutures.slice(0, 6);
  const topCommodity = (commoditySpots.length ? [...commoditySpots].sort(byVolDesc) : commodityFutures).slice(0, 6);

  const underlyings = [...new Set(stockFuturesAll.map(und).filter(Boolean))];
  let fnoStocks = underlyings.map((u) => bySym.get(u) ?? nearest.get(u)).filter((r): r is MarketRow => !!r);
  if (!fnoStocks.length) fnoStocks = equities.length ? equities : stockFutures;
  const withChange = fnoStocks.filter((r) => r.change !== null && Number.isFinite(r.change));
  const sorted = [...withChange].sort((a, b) => (b.change ?? 0) - (a.change ?? 0));

  return {
    topEquity,
    topCommodity,
    gainers: sorted.slice(0, 8),
    losers: [...sorted].reverse().slice(0, 8),
    indexFutures,
    stockFutures,
    commodityFutures,
  };
};

/** An index card opens its option chain; anything else its instrument (openRow). */
export const fnoRowTarget = (r: MarketRow): { kind: 'chain'; underlying: string } | { kind: 'instrument'; symbol: string } =>
  isIndexRow(r)
    ? { kind: 'chain', underlying: und(r) || r.instrument.symbol }
    : { kind: 'instrument', symbol: r.instrument.symbol };

/** "28 Oct 26" — an expiry as the option chain labels it. */
export const fmtExpiry = (iso: string | null | undefined): string => {
  if (!iso) return '';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${String(d.getDate()).padStart(2, '0')} ${months[d.getMonth()]} ${String(d.getFullYear()).slice(-2)}`;
};
