/**
 * Chart timeframes.
 *
 * `apiValue` is what the candles endpoint accepts. `1M` has no server-side
 * bucket, so it is DERIVED by aggregating daily candles on the client.
 * `derivedFrom` records that explicitly rather than silently serving the
 * trader a weekly chart labelled monthly.
 */
export type TimeframeId = '1m' | '5m' | '15m' | '30m' | '1h' | '4h' | '1d' | '1w' | '1M';

export interface Timeframe {
  id: TimeframeId;
  label: string;
  /** Timeframe the server is actually queried with. */
  apiValue: string;
  /** Bucket width in ms, used for gap detection and candle bucketing. */
  ms: number;
  /** Set when the series is aggregated client-side from a smaller bucket. */
  derivedFrom?: TimeframeId;
  /** Aggregation factor when derived. */
  derivedFactor?: number;
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const TIMEFRAMES: readonly Timeframe[] = [
  { id: '1m', label: '1m', apiValue: '1m', ms: MIN },
  { id: '5m', label: '5m', apiValue: '5m', ms: 5 * MIN },
  { id: '15m', label: '15m', apiValue: '15m', ms: 15 * MIN },
  { id: '30m', label: '30m', apiValue: '30m', ms: 30 * MIN },
  { id: '1h', label: '1H', apiValue: '1h', ms: HOUR },
  { id: '4h', label: '4H', apiValue: '4h', ms: 4 * HOUR },
  { id: '1d', label: '1D', apiValue: '1d', ms: DAY },
  { id: '1w', label: '1W', apiValue: '1w', ms: 7 * DAY },
  // ~1 calendar month of trading days, folded from the daily series.
  { id: '1M', label: '1M', apiValue: '1d', ms: 30 * DAY, derivedFrom: '1d', derivedFactor: 22 },
];

const BY_ID = new Map<TimeframeId, Timeframe>(TIMEFRAMES.map((t) => [t.id, t]));

export const DEFAULT_TIMEFRAME: TimeframeId = '1h';

export const getTimeframe = (id: TimeframeId): Timeframe => {
  const tf = BY_ID.get(id);
  if (!tf) throw new Error(`Unknown timeframe: ${id}`);
  return tf;
};

/**
 * How many candles to request. A derived timeframe needs `factor` times
 * more raw candles to produce the same number of visible bars.
 */
export const candleLimitFor = (id: TimeframeId, visible = 500): number => {
  const tf = getTimeframe(id);
  const factor = tf.derivedFactor ?? 1;
  return Math.min(5000, visible * factor);
};
