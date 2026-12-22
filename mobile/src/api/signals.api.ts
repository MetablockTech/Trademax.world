import { get } from './client';

/**
 * Signals & Research — GET /api/signals, /api/signals/stats and
 * /api/signals/technicals/:symbol (backend/src/controllers/signalController).
 *
 * The broker's desk publishes Buy / Sell calls (entry, stop-loss, up to three
 * targets); the server follows each one against the live price. Technicals is
 * the server's reading of any symbol: oscillators, moving averages, pivots and
 * a suggested setup. Every adapter tolerates a missing field — the same rule
 * the other API modules follow.
 */

export type SignalStatus = 'ACTIVE' | 'TARGET_HIT' | 'SL_HIT' | 'EXPIRED' | 'CLOSED' | 'CANCELLED';
export type Rating = 'STRONG_BUY' | 'BUY' | 'NEUTRAL' | 'SELL' | 'STRONG_SELL';
export type Reading = 'BUY' | 'SELL' | 'NEUTRAL';

export interface Signal {
  id: string;
  symbol: string;
  instrumentName: string;
  side: 'BUY' | 'SELL';
  entry: number;
  stopLoss: number;
  targets: number[];
  targetsHit: number;
  timeframe: string;
  note: string;
  source: 'MANUAL' | 'TECHNICAL';
  status: SignalStatus;
  livePrice: number | null;
  closePrice: number | null;
  movePct: number | null;
  precision: number;
  createdAt: string;
  expiresAt: string | null;
}

export interface SignalStats {
  active: number;
  closed: number;
  hitRate: number | null;
}

export interface IndicatorRow {
  name: string;
  value: number | null;
  action: Reading;
}

export interface ReadingBlock {
  rating: Rating;
  buy: number;
  sell: number;
  neutral: number;
  items: IndicatorRow[];
}

export interface Technicals {
  symbol: string;
  name: string;
  timeframe: string;
  insufficient: boolean;
  message: string | null;
  price: number | null;
  summary: { rating: Rating; buy: number; sell: number; neutral: number } | null;
  oscillators: ReadingBlock | null;
  movingAverages: ReadingBlock | null;
  atr: number | null;
  pivots: Record<'pivot' | 'r1' | 'r2' | 'r3' | 's1' | 's2' | 's3', number | null> | null;
  setup: { side: 'BUY' | 'SELL'; entry: number; stopLoss: number; targets: number[]; basis: string } | null;
}

type Raw = Record<string, unknown>;

const str = (v: unknown, fallback = ''): string =>
  (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : fallback);
const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
const nums = (v: unknown): number[] => (Array.isArray(v) ? v.map(num).filter((n): n is number => n != null) : []);
const RATINGS: Rating[] = ['STRONG_BUY', 'BUY', 'NEUTRAL', 'SELL', 'STRONG_SELL'];
const rating = (v: unknown): Rating => (RATINGS.includes(v as Rating) ? (v as Rating) : 'NEUTRAL');
const reading = (v: unknown): Reading => (v === 'BUY' || v === 'SELL' ? v : 'NEUTRAL');
const STATUSES: SignalStatus[] = ['ACTIVE', 'TARGET_HIT', 'SL_HIT', 'EXPIRED', 'CLOSED', 'CANCELLED'];

export const toSignal = (r: Raw): Signal => ({
  id: str(r._id) || str(r.id),
  symbol: str(r.symbol),
  instrumentName: str(r.instrumentName),
  side: r.side === 'SELL' ? 'SELL' : 'BUY',
  entry: num(r.entry) ?? 0,
  stopLoss: num(r.stopLoss) ?? 0,
  targets: nums(r.targets),
  targetsHit: num(r.targetsHit) ?? 0,
  timeframe: str(r.timeframe, '1h'),
  note: str(r.note),
  source: r.source === 'TECHNICAL' ? 'TECHNICAL' : 'MANUAL',
  status: STATUSES.includes(r.status as SignalStatus) ? (r.status as SignalStatus) : 'ACTIVE',
  livePrice: num(r.livePrice),
  closePrice: num(r.closePrice),
  movePct: num(r.movePct),
  precision: num(r.precision) ?? 2,
  createdAt: str(r.createdAt),
  expiresAt: r.expiresAt ? str(r.expiresAt) : null,
});

const toBlock = (r: unknown): ReadingBlock | null => {
  if (!r || typeof r !== 'object') return null;
  const b = r as Raw;
  return {
    rating: rating(b.rating),
    buy: num(b.buy) ?? 0,
    sell: num(b.sell) ?? 0,
    neutral: num(b.neutral) ?? 0,
    items: Array.isArray(b.items)
      ? (b.items as Raw[]).map((x) => ({ name: str(x.name), value: num(x.value), action: reading(x.action) }))
      : [],
  };
};

export const toTechnicals = (r: Raw): Technicals => {
  const s = r.summary as Raw | undefined;
  const p = r.pivots as Raw | undefined;
  const st = r.setup as Raw | undefined;
  return {
    symbol: str(r.symbol),
    name: str(r.name),
    timeframe: str(r.timeframe, '1h'),
    insufficient: r.insufficient === true,
    message: r.message ? str(r.message) : null,
    price: num(r.price),
    summary: s ? { rating: rating(s.rating), buy: num(s.buy) ?? 0, sell: num(s.sell) ?? 0, neutral: num(s.neutral) ?? 0 } : null,
    oscillators: toBlock(r.oscillators),
    movingAverages: toBlock(r.movingAverages),
    atr: num(r.atr),
    pivots: p
      ? { pivot: num(p.pivot), r1: num(p.r1), r2: num(p.r2), r3: num(p.r3), s1: num(p.s1), s2: num(p.s2), s3: num(p.s3) }
      : null,
    setup: st
      ? { side: st.side === 'SELL' ? 'SELL' : 'BUY', entry: num(st.entry) ?? 0, stopLoss: num(st.stopLoss) ?? 0, targets: nums(st.targets), basis: str(st.basis) }
      : null,
  };
};

export const signalsApi = {
  list: async (status: 'active' | 'closed' | 'all'): Promise<Signal[]> => {
    const body = await get<{ items?: Raw[] } | Raw[]>('/api/signals', { params: { status } }, 'signals.list');
    const items = Array.isArray(body) ? body : Array.isArray(body?.items) ? body.items : [];
    return items.map(toSignal);
  },
  stats: async (): Promise<SignalStats> => {
    const r = await get<Raw>('/api/signals/stats', {}, 'signals.stats');
    return { active: num(r?.active) ?? 0, closed: num(r?.closed) ?? 0, hitRate: num(r?.hitRate) };
  },
  technicals: async (symbol: string, timeframe: string): Promise<Technicals> => {
    const r = await get<Raw>(`/api/signals/technicals/${encodeURIComponent(symbol)}`, { params: { timeframe } }, 'signals.technicals');
    return toTechnicals(r || {});
  },
};
