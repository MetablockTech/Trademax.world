import type { Candle } from '@/types/market';

/**
 * Indicator contract.
 *
 * Every indicator exposes two paths:
 *
 *   `compute(candles, params)` — a full pass over history, run ONCE when
 *   the indicator is added or its parameters change. This is the only
 *   expensive operation, and the chart defers it off the interaction
 *   frame so it cannot stutter a scroll.
 *
 *   `update(state, candle)` — an O(1) step for the newest candle. This is
 *   what runs on every tick. An EMA carries one number forward; an RSI
 *   carries two averages; none of them re-walk the series.
 *
 * That split is the whole answer to "indicator calculations must not
 * block the UI thread" (spec 6): the per-tick path does a handful of
 * arithmetic operations, and the O(n) path happens at most once per
 * configuration change.
 */

export type IndicatorId =
  | 'sma'
  | 'ema'
  | 'ma'
  | 'rsi'
  | 'macd'
  | 'bollinger'
  | 'stochastic'
  | 'atr';

/** Where the indicator draws: over the price, or in its own pane below. */
export type IndicatorPane = 'overlay' | 'separate';

export type PriceSource = 'close' | 'open' | 'high' | 'low' | 'hl2' | 'hlc3' | 'ohlc4';

export interface IndicatorPoint {
  time: number;
  value: number;
}

/** One drawable line produced by an indicator. */
export interface IndicatorSeries {
  key: string;
  label: string;
  points: IndicatorPoint[];
  color: string;
  lineWidth?: number;
  /** Bollinger's fill and MACD's histogram render differently from lines. */
  style?: 'line' | 'histogram' | 'band';
}

export interface IndicatorResult {
  series: IndicatorSeries[];
  /** Opaque carry-over state for the incremental path. */
  state: unknown;
}

export interface IndicatorParamSpec {
  key: string;
  label: string;
  type: 'number' | 'source' | 'color';
  default: number | string;
  min?: number;
  max?: number;
  step?: number;
}

export interface IndicatorDefinition {
  id: IndicatorId;
  name: string;
  description: string;
  pane: IndicatorPane;
  params: IndicatorParamSpec[];
  /** Fixed scale bounds for oscillators, e.g. RSI 0-100. */
  scale?: { min: number; max: number };
  /** Reference levels drawn as dashed guides (RSI 30/70, stochastic 20/80). */
  levels?: number[];
  compute: (candles: readonly Candle[], params: IndicatorParams) => IndicatorResult;
  update: (
    state: unknown,
    candle: Candle,
    params: IndicatorParams,
  ) => { values: Record<string, number | null>; state: unknown };
}

export type IndicatorParams = Record<string, number | string>;

/** A configured instance on the chart. */
export interface IndicatorInstance {
  /** Unique per instance — two EMAs with different periods coexist. */
  instanceId: string;
  id: IndicatorId;
  params: IndicatorParams;
  enabled: boolean;
}

export const priceOf = (candle: Candle, source: PriceSource): number => {
  switch (source) {
    case 'open':
      return candle.open;
    case 'high':
      return candle.high;
    case 'low':
      return candle.low;
    case 'hl2':
      return (candle.high + candle.low) / 2;
    case 'hlc3':
      return (candle.high + candle.low + candle.close) / 3;
    case 'ohlc4':
      return (candle.open + candle.high + candle.low + candle.close) / 4;
    case 'close':
    default:
      return candle.close;
  }
};

export const numParam = (params: IndicatorParams, key: string, fallback: number): number => {
  const value = params[key];
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export const sourceParam = (params: IndicatorParams, key = 'source'): PriceSource =>
  (params[key] as PriceSource) ?? 'close';
