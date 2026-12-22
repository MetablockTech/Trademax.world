import { getTimeframe, type TimeframeId } from '@/constants/timeframes';
import type { Candle } from '@/types/market';
import type { CandleEvent } from '@/types/ws';
import { toNumber } from '@/utils/decimal';

/**
 * Candle bucketing and aggregation.
 *
 * Two jobs:
 *   1. fold a fine series into a coarser one (the derived 1M timeframe)
 *   2. maintain the CURRENT candle from live ticks, so the chart's last
 *      bar breathes with the market between server candle updates
 *
 * Both are pure functions over plain data. The chart calls them and hands
 * the result to `series.update()`, which is what keeps the rendering path
 * incremental rather than a full re-set (spec 5).
 */

/** Floors a timestamp (seconds) to its bucket start. */
export const bucketStart = (timeSeconds: number, bucketMs: number): number => {
  const bucketSeconds = Math.floor(bucketMs / 1000);
  return Math.floor(timeSeconds / bucketSeconds) * bucketSeconds;
};

/**
 * Folds candles into a coarser timeframe.
 *
 * OHLC aggregation rules: open of the first bar, close of the last, the
 * extremes of the range, and the sum of volume. Anything else would
 * misrepresent the period.
 */
export const aggregate = (candles: readonly Candle[], targetMs: number): Candle[] => {
  if (candles.length === 0) return [];

  const out: Candle[] = [];
  let current: Candle | null = null;
  let currentBucket = -1;

  for (const candle of candles) {
    const bucket = bucketStart(candle.time, targetMs);

    if (current === null || bucket !== currentBucket) {
      if (current !== null) out.push(current);
      currentBucket = bucket;
      current = {
        time: bucket,
        open: candle.open,
        high: candle.high,
        low: candle.low,
        close: candle.close,
        volume: candle.volume,
      };
      continue;
    }

    current.high = Math.max(current.high, candle.high);
    current.low = Math.min(current.low, candle.low);
    current.close = candle.close;
    current.volume += candle.volume;
  }

  if (current !== null) out.push(current);
  return out;
};

/**
 * Prepares a series for a timeframe, folding it first when the timeframe
 * is derived rather than served directly.
 */
export const prepareSeries = (
  candles: readonly Candle[],
  timeframe: TimeframeId,
): Candle[] => {
  const tf = getTimeframe(timeframe);
  if (!tf.derivedFrom) return [...candles];
  return aggregate(candles, tf.ms);
};

/**
 * Folds a trade print into the current candle.
 *
 * Returns the candle to pass to `series.update()` and whether it is a NEW
 * bucket. That distinction is what lets the chart append rather than
 * rebuild: lightweight-charts treats an update at an existing time as an
 * in-place edit and an update at a later time as an append, so the chart
 * never has to re-set its whole dataset for one tick.
 */
export interface TickFold {
  candle: Candle;
  isNewBucket: boolean;
}

export const foldTick = (
  current: Candle | null,
  price: number,
  timestampMs: number,
  bucketMs: number,
  volume = 0,
): TickFold => {
  const time = bucketStart(Math.floor(timestampMs / 1000), bucketMs);

  if (current === null || time > current.time) {
    // A new bucket opens at the trade price on all four legs.
    return {
      candle: { time, open: price, high: price, low: price, close: price, volume },
      isNewBucket: true,
    };
  }

  // A tick older than the current bucket is out-of-order (a late frame
  // after a reconnect). Applying it would rewrite the bar backwards, so
  // it only ever extends the range, never moves the close.
  if (time < current.time) {
    return {
      candle: {
        ...current,
        high: Math.max(current.high, price),
        low: Math.min(current.low, price),
      },
      isNewBucket: false,
    };
  }

  return {
    candle: {
      time: current.time,
      open: current.open,
      high: Math.max(current.high, price),
      low: Math.min(current.low, price),
      close: price,
      volume: current.volume + volume,
    },
    isNewBucket: false,
  };
};

/** Converts a server candle event to the chart's candle shape. */
export const adaptCandleEvent = (event: CandleEvent): Candle | null => {
  const raw = event.openTime;
  const ms = typeof raw === 'number' ? raw : new Date(raw).getTime();
  if (!Number.isFinite(ms)) return null;

  return {
    time: Math.floor(ms / 1000),
    open: toNumber(event.open),
    high: toNumber(event.high),
    low: toNumber(event.low),
    close: toNumber(event.close),
    volume: toNumber(event.volume),
  };
};

/**
 * Merges a server candle into the local series.
 *
 * The server's bar always wins over the locally-folded one: it has every
 * trade, while the client only has the ticks it happened to receive.
 */
export const mergeServerCandle = (
  series: Candle[],
  incoming: Candle,
): { series: Candle[]; appended: boolean } => {
  const last = series[series.length - 1];

  if (!last || incoming.time > last.time) {
    return { series: [...series, incoming], appended: true };
  }
  if (incoming.time === last.time) {
    const next = [...series];
    next[next.length - 1] = incoming;
    return { series: next, appended: false };
  }

  // Late arrival for an earlier bucket — correct it in place if found.
  const index = series.findIndex((c) => c.time === incoming.time);
  if (index === -1) return { series, appended: false };
  const next = [...series];
  next[index] = incoming;
  return { series: next, appended: false };
};
