import { ENDPOINTS } from '@/constants/env';

import { get } from './client';
import { instrumentsApi, type InstrumentWithQuote } from './instruments.api';

/**
 * The Markets screens' reads beyond the instruments themselves: the option
 * chain, the Indian "stocks in news" headlines, and the economic calendar
 * with the admin's switch and events (Admin → Economic Calendar).
 */

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Raw) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/* ── Option chain ─────────────────────────────────────────────────────── */

/** One side of a strike, as the server validated it (services/optionChain). */
export interface OptionLeg {
  symbol: string;
  /** Null when the server judged the price untrustworthy — shown as "--", never 0.00. */
  ltp: string | null;
  valid: boolean;
  stale: boolean;
  ageSec: number | null;
  reason: string | null;
  iv: number | null;
  delta: number | null;
  theta: number | null;
}

export interface OptionChain {
  underlying: string;
  expiry: string | null;
  expiries: string[];
  /** The forward the chain is priced against. */
  spot: string | null;
  atm: string | null;
  rows: { strike: string; ce: OptionLeg | null; pe: OptionLeg | null }[];
  futures: { symbol: string; expiryDate: string | null; lastPrice: string | null; lotSize: string | null }[];
  /** No same-expiry future — pricing used a different-expiry forward. */
  expiryBasisWarning: boolean;
  lastUpdated: string | null;
}

const adaptLeg = (raw: unknown): OptionLeg | null => {
  if (!raw || typeof raw !== 'object') return null;
  const r = obj(raw);
  return {
    symbol: str(r.symbol),
    ltp: r.ltp === null || r.ltp === undefined ? null : str(r.ltp),
    valid: r.valid === true,
    stale: r.stale === true,
    ageSec: num(r.ageSec),
    reason: str(r.reason) || null,
    iv: num(r.iv),
    delta: num(r.delta),
    theta: num(r.theta),
  };
};

export const adaptOptionChain = (raw: unknown): OptionChain => {
  const r = obj(raw);
  return {
    underlying: str(r.underlying).toUpperCase(),
    expiry: str(r.expiry) || null,
    expiries: list(r.expiries).map(str).filter(Boolean),
    spot: r.spot === null || r.spot === undefined ? null : str(r.spot),
    atm: r.atm === null || r.atm === undefined ? null : str(r.atm),
    rows: list(r.rows).map((x) => {
      const q = obj(x);
      return { strike: str(q.strike), ce: adaptLeg(q.ce), pe: adaptLeg(q.pe) };
    }),
    futures: list(r.futures).map((x) => {
      const q = obj(x);
      return {
        symbol: str(q.symbol),
        expiryDate: str(q.expiryDate) || null,
        lastPrice: q.lastPrice === null || q.lastPrice === undefined ? null : str(q.lastPrice),
        lotSize: q.lotSize === null || q.lotSize === undefined ? null : str(q.lotSize),
      };
    }).filter((f) => f.symbol),
    expiryBasisWarning: r.expiryBasisWarning === true,
    lastUpdated: str(r.lastUpdated) || null,
  };
};

/** FnoHome's ATM IV: the mean of the ATM strike's call and put IVs, in percent. */
export const atmIv = (chain: OptionChain | null): number | null => {
  if (!chain?.atm) return null;
  const row = chain.rows.find((r) => r.strike === chain.atm);
  const ivs = [row?.ce?.iv, row?.pe?.iv].filter((v): v is number => v !== null && v !== undefined);
  return ivs.length ? (ivs.reduce((a, b) => a + b, 0) / ivs.length) * 100 : null;
};

/* ── Headlines and calendar ───────────────────────────────────────────── */

export interface Headline {
  id: string;
  title: string;
  url: string;
  source: string | null;
  symbol: string | null;
  publishedAt: string | null;
}

export interface CalendarEvent {
  id: string;
  date: string;
  ts: number;
  country: string;
  currency: string;
  impact: string;
  event: string;
  forecast: string | null;
  previous: string | null;
  actual: string | null;
  isAdmin: boolean;
}

/** A figure as the feed labelled it ("3.2%"), else the number with the admin's unit; "—" is none. */
const valueText = (label: unknown, v: unknown, unit: string): string | null => {
  const l = str(label).trim();
  if (l && l !== '—') return l;
  if (v === null || v === undefined || v === '') return null;
  return `${str(v)}${unit}`;
};

const adaptEvent = (raw: unknown, isAdmin: boolean): CalendarEvent | null => {
  const r = obj(raw);
  const date = str(r.date) || str(r.datetime) || str(r.time);
  const ts = Date.parse(date);
  const event = str(r.event) || str(r.title);
  if (!event || Number.isNaN(ts)) return null;
  const unit = str(r.unit);
  return {
    id: str(r.id) || str(r._id) || `${isAdmin ? 'adm' : 'ev'}-${ts}-${event}`,
    date: new Date(ts).toISOString(),
    ts,
    country: str(r.country),
    currency: str(r.currency),
    impact: str(r.impact).toUpperCase() || 'LOW',
    event,
    forecast: valueText(r.forecastLabel, r.forecast ?? r.consensus, unit),
    previous: valueText(r.previousLabel, r.previous, unit),
    actual: valueText(r.actualLabel, r.actual, unit),
    isAdmin,
  };
};

export const marketsApi = {
  /** The full trader catalog (options excluded by the server). */
  catalog(): Promise<InstrumentWithQuote[]> {
    return instrumentsApi.list();
  },

  async optionChain(underlying: string, expiry?: string | null): Promise<OptionChain> {
    const params: Record<string, string> = { underlying: underlying.toUpperCase() };
    if (expiry) params.expiry = expiry;
    return adaptOptionChain(await get<unknown>(ENDPOINTS.optionChain, { params }, 'markets.optionChain'));
  },

  /** "Stocks in news today" — RSS headlines, stock-matched first. */
  async stocksInNews(limit = 8): Promise<Headline[]> {
    const body = await get<unknown>(ENDPOINTS.newsFeed, { params: { market: 'INDIA', limit } }, 'markets.newsFeed');
    return list(body)
      .map((x): Headline => {
        const r = obj(x);
        return {
          id: str(r.id) || str(r.link) || str(r.url) || str(r.title),
          title: str(r.title),
          url: str(r.link) || str(r.url),
          source: str(r.source) || str(r.publisher) || null,
          symbol: str(r.symbol) || null,
          publishedAt: str(r.publishedAt) || str(r.pubDate) || null,
        };
      })
      .filter((h) => h.title && /^https?:\/\//i.test(h.url));
  },

  /**
   * The economic calendar as the web shows it: the live feed, plus the
   * admin's own events; `enabled: false` is the admin's switch off.
   */
  async economicCalendar(): Promise<{ enabled: boolean; events: CalendarEvent[] }> {
    const [live, cfg] = await Promise.allSettled([
      get<unknown>(ENDPOINTS.economicCalendarLive, {}, 'markets.calendar'),
      get<unknown>(ENDPOINTS.economicCalendarConfig, {}, 'markets.calendarConfig'),
    ]);
    const c = cfg.status === 'fulfilled' ? obj(cfg.value) : {};
    const enabled = c.enabled !== false;
    const liveEvents = live.status === 'fulfilled' ? list(live.value).map((e) => adaptEvent(e, false)) : [];
    const adminEvents = list(c.events).map((e) => adaptEvent(e, true));
    const events = [...liveEvents, ...adminEvents].filter((e): e is CalendarEvent => e !== null);
    return { enabled, events };
  },
};

/** The next `max` events from now (the web's calendar card), soonest first. */
export const upcomingEvents = (events: readonly CalendarEvent[], now: number, max = 8): CalendarEvent[] =>
  events.filter((e) => e.ts >= now).sort((a, b) => a.ts - b.ts).slice(0, max);
