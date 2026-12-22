import { ENDPOINTS } from '@/constants/env';
import { getTimeframe, type TimeframeId, candleLimitFor } from '@/constants/timeframes';
import type { InstrumentCategory } from '@/constants/trading';
import type { ApiCandle, Candle, Instrument, Quote } from '@/types/market';
import { toNumber, toNumberOrNull } from '@/utils/decimal';

import { buildPath, get } from './client';

interface RawInstrument {
  _id?: string;
  id?: string;
  symbol: string;
  name: string;
  category: InstrumentCategory;
  baseCurrency: string;
  quoteCurrency: string;
  pricePrecision?: number;
  quantityPrecision?: number;
  minOrderSize?: string;
  maxOrderSize?: string;
  lotSize?: string;
  tickSize?: string;
  tradingEnabled?: boolean;
  marketDataEnabled?: boolean;
  isActive?: boolean;
  exchange?: string | null;
  logoUrl?: string | null;
  segment?: string | null;
  underlying?: string | null;
  expiryDate?: string | null;
  // Quote fields the watchlist endpoint folds into the instrument row.
  lastPrice?: string;
  bid?: string;
  ask?: string;
  change24h?: number;
  dayHigh?: string;
  dayLow?: string;
  open?: string;
  previousClose?: string;
  volume24h?: string;
  ts?: number;
}

export const adaptInstrument = (raw: RawInstrument): Instrument => ({
  id: String(raw._id ?? raw.id ?? raw.symbol),
  symbol: raw.symbol.toUpperCase(),
  name: raw.name,
  category: raw.category,
  baseCurrency: raw.baseCurrency,
  quoteCurrency: raw.quoteCurrency,
  // Defaults mirror the server's own schema defaults so a partial
  // document never renders a price at the wrong precision.
  pricePrecision: raw.pricePrecision ?? 2,
  quantityPrecision: raw.quantityPrecision ?? 4,
  minOrderSize: raw.minOrderSize ?? '0.001',
  maxOrderSize: raw.maxOrderSize ?? '1000000',
  lotSize: raw.lotSize ?? '0.001',
  tickSize: raw.tickSize ?? '0.01',
  tradingEnabled: raw.tradingEnabled ?? true,
  marketDataEnabled: raw.marketDataEnabled ?? true,
  isActive: raw.isActive ?? true,
  exchange: raw.exchange ?? null,
  logoUrl: raw.logoUrl ?? null,
  segment: raw.segment ?? null,
  underlying: raw.underlying ? String(raw.underlying).toUpperCase() : null,
  expiryDate: raw.expiryDate ?? null,
});

/**
 * Builds the initial quote from whatever the REST snapshot carries.
 *
 * `ts` falls back to 0 rather than `Date.now()` on purpose: stamping a
 * snapshot with the device clock would make an hours-old price look like
 * it arrived this instant, defeating the staleness indicator (§14).
 */
export const adaptQuote = (raw: RawInstrument): Quote | null => {
  const last = raw.lastPrice ?? null;
  const bid = raw.bid ?? null;
  const ask = raw.ask ?? null;
  if (last === null && bid === null && ask === null) return null;

  const lastNum = toNumberOrNull(last);
  const prevClose = toNumberOrNull(raw.previousClose);
  const change =
    lastNum !== null && prevClose !== null && prevClose !== 0
      ? (lastNum - prevClose).toString()
      : null;

  return {
    symbol: raw.symbol.toUpperCase(),
    bid,
    ask,
    last,
    change,
    changePercent: raw.change24h ?? null,
    dayHigh: raw.dayHigh ?? null,
    dayLow: raw.dayLow ?? null,
    open: raw.open ?? null,
    previousClose: raw.previousClose ?? null,
    volume: raw.volume24h ?? null,
    ts: raw.ts ?? 0,
    direction: 'flat',
  };
};

export interface InstrumentWithQuote {
  instrument: Instrument;
  quote: Quote | null;
}

const adaptRow = (raw: RawInstrument): InstrumentWithQuote => ({
  instrument: adaptInstrument(raw),
  quote: adaptQuote(raw),
});

/** Candle times are epoch SECONDS — the unit lightweight-charts expects. */
export const adaptCandle = (raw: ApiCandle): Candle => ({
  time: Math.floor(new Date(raw.openTime).getTime() / 1000),
  open: toNumber(raw.open),
  high: toNumber(raw.high),
  low: toNumber(raw.low),
  close: toNumber(raw.close),
  volume: toNumber(raw.volume),
});

export const instrumentsApi = {
  async list(params: { category?: InstrumentCategory; limit?: number } = {}): Promise<
    InstrumentWithQuote[]
  > {
    const rows = await get<RawInstrument[]>(
      ENDPOINTS.instruments,
      { params },
      'instruments.list',
    );
    return (rows ?? []).map(adaptRow);
  },

  /** The trader's own watchlist, price fields included. */
  async watchlist(): Promise<InstrumentWithQuote[]> {
    const rows = await get<RawInstrument[]>(ENDPOINTS.watchlist, {}, 'instruments.watchlist');
    return (rows ?? []).map(adaptRow);
  },

  async search(query: string, signal?: AbortSignal): Promise<InstrumentWithQuote[]> {
    const rows = await get<RawInstrument[]>(
      ENDPOINTS.instrumentSearch,
      { params: { q: query }, ...(signal ? { signal } : {}) },
      'instruments.search',
    );
    return (rows ?? []).map(adaptRow);
  },

  async getOne(symbol: string): Promise<InstrumentWithQuote> {
    const raw = await get<RawInstrument>(
      `${ENDPOINTS.instruments}/${encodeURIComponent(symbol.toUpperCase())}`,
      {},
      'instruments.getOne',
    );
    return adaptRow(raw);
  },

  /**
   * Historical candles, oldest first.
   *
   * A derived timeframe (1M) is requested at its source resolution and
   * folded by the caller — see `charts/candleAggregator.ts`.
   */
  async candles(
    symbol: string,
    timeframe: TimeframeId,
    limit?: number,
  ): Promise<Candle[]> {
    const tf = getTimeframe(timeframe);
    const path = buildPath(ENDPOINTS.candles, { symbol: symbol.toUpperCase() });
    const rows = await get<ApiCandle[]>(
      path,
      { params: { timeframe: tf.apiValue, limit: limit ?? candleLimitFor(timeframe) } },
      'instruments.candles',
    );
    return (rows ?? [])
      .map(adaptCandle)
      .filter((c) => Number.isFinite(c.time) && c.time > 0)
      .sort((a, b) => a.time - b.time);
  },
};
