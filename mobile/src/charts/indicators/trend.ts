import type { Candle } from '@/types/market';

import {
  numParam,
  priceOf,
  sourceParam,
  type IndicatorDefinition,
  type IndicatorParams,
  type IndicatorPoint,
  type IndicatorResult,
} from './types';

/** Shared palette so a chart with several indicators stays readable. */
export const INDICATOR_COLORS = {
  primary: '#1E63E9',
  secondary: '#E08A00',
  tertiary: '#8E44AD',
  band: '#8A929E',
  positive: '#0F9D58',
  negative: '#E02F2F',
} as const;

// ── Simple Moving Average ────────────────────────────────────────────

interface SmaState {
  /** The window, kept so the incremental step can evict the oldest value. */
  window: number[];
  sum: number;
  period: number;
}

export const computeSma = (
  candles: readonly Candle[],
  period: number,
  source: Parameters<typeof priceOf>[1],
): { points: IndicatorPoint[]; state: SmaState } => {
  const points: IndicatorPoint[] = [];
  const window: number[] = [];
  let sum = 0;

  for (const candle of candles) {
    const price = priceOf(candle, source);
    window.push(price);
    sum += price;
    if (window.length > period) {
      sum -= window.shift() as number;
    }
    // No value until the window is full — plotting a partial average as
    // if it were a 20-period SMA would misstate the first 19 bars.
    if (window.length === period) {
      points.push({ time: candle.time, value: sum / period });
    }
  }

  return { points, state: { window, sum, period } };
};

export const smaDefinition: IndicatorDefinition = {
  id: 'sma',
  name: 'Simple Moving Average',
  description: 'Unweighted mean of the last N closes.',
  pane: 'overlay',
  params: [
    { key: 'period', label: 'Period', type: 'number', default: 20, min: 2, max: 400, step: 1 },
    { key: 'source', label: 'Source', type: 'source', default: 'close' },
  ],

  compute(candles, params): IndicatorResult {
    const period = numParam(params, 'period', 20);
    const { points, state } = computeSma(candles, period, sourceParam(params));
    return {
      series: [
        {
          key: 'sma',
          label: `SMA ${period}`,
          points,
          color: INDICATOR_COLORS.primary,
          lineWidth: 1.5,
        },
      ],
      state,
    };
  },

  /**
   * O(1): add the new price, drop the oldest. The running sum means the
   * window length never affects per-tick cost.
   */
  update(rawState, candle, params) {
    const state = rawState as SmaState;
    const period = numParam(params, 'period', 20);
    const price = priceOf(candle, sourceParam(params));

    const window = [...state.window, price];
    let sum = state.sum + price;
    while (window.length > period) {
      sum -= window.shift() as number;
    }

    return {
      values: { sma: window.length === period ? sum / period : null },
      state: { window, sum, period },
    };
  },
};

// ── Exponential Moving Average ───────────────────────────────────────

interface EmaState {
  previous: number | null;
  multiplier: number;
  /** Bars seen so far, used to seed from an SMA of the first `period`. */
  count: number;
  seedSum: number;
  period: number;
}

export const computeEma = (
  candles: readonly Candle[],
  period: number,
  source: Parameters<typeof priceOf>[1],
): { points: IndicatorPoint[]; state: EmaState } => {
  const points: IndicatorPoint[] = [];
  const multiplier = 2 / (period + 1);
  let previous: number | null = null;
  let seedSum = 0;
  let count = 0;

  for (const candle of candles) {
    const price = priceOf(candle, source);
    count += 1;

    if (previous === null) {
      // Seed with an SMA of the first `period` bars — the standard
      // convention, and far more stable than seeding from bar one.
      seedSum += price;
      if (count === period) {
        previous = seedSum / period;
        points.push({ time: candle.time, value: previous });
      }
      continue;
    }

    previous = (price - previous) * multiplier + previous;
    points.push({ time: candle.time, value: previous });
  }

  return { points, state: { previous, multiplier, count, seedSum, period } };
};

export const emaDefinition: IndicatorDefinition = {
  id: 'ema',
  name: 'Exponential Moving Average',
  description: 'Weighted mean that reacts faster to recent price.',
  pane: 'overlay',
  params: [
    { key: 'period', label: 'Period', type: 'number', default: 21, min: 2, max: 400, step: 1 },
    { key: 'source', label: 'Source', type: 'source', default: 'close' },
  ],

  compute(candles, params): IndicatorResult {
    const period = numParam(params, 'period', 21);
    const { points, state } = computeEma(candles, period, sourceParam(params));
    return {
      series: [
        {
          key: 'ema',
          label: `EMA ${period}`,
          points,
          color: INDICATOR_COLORS.secondary,
          lineWidth: 1.5,
        },
      ],
      state,
    };
  },

  /** O(1) and allocation-free — a single multiply-add carried forward. */
  update(rawState, candle, params) {
    const state = rawState as EmaState;
    const price = priceOf(candle, sourceParam(params));
    const period = numParam(params, 'period', 21);

    if (state.previous === null) {
      const count = state.count + 1;
      const seedSum = state.seedSum + price;
      if (count < period) {
        return { values: { ema: null }, state: { ...state, count, seedSum } };
      }
      const seeded = seedSum / period;
      return { values: { ema: seeded }, state: { ...state, previous: seeded, count, seedSum } };
    }

    const next = (price - state.previous) * state.multiplier + state.previous;
    return { values: { ema: next }, state: { ...state, previous: next, count: state.count + 1 } };
  },
};

/**
 * "Moving Average" as a single configurable indicator, so a trader can
 * flip an MA between simple and exponential without removing it.
 */
export const maDefinition: IndicatorDefinition = {
  id: 'ma',
  name: 'Moving Average',
  description: 'Simple or exponential moving average.',
  pane: 'overlay',
  params: [
    { key: 'period', label: 'Period', type: 'number', default: 50, min: 2, max: 400, step: 1 },
    { key: 'method', label: 'Method', type: 'source', default: 'ema' },
    { key: 'source', label: 'Source', type: 'source', default: 'close' },
  ],

  compute(candles, params): IndicatorResult {
    const period = numParam(params, 'period', 50);
    const exponential = String(params.method ?? 'ema') === 'ema';
    const result = exponential
      ? computeEma(candles, period, sourceParam(params))
      : computeSma(candles, period, sourceParam(params));

    return {
      series: [
        {
          key: 'ma',
          label: `${exponential ? 'EMA' : 'SMA'} ${period}`,
          points: result.points,
          color: INDICATOR_COLORS.tertiary,
          lineWidth: 1.5,
        },
      ],
      state: { exponential, inner: result.state },
    };
  },

  update(rawState, candle, params) {
    const state = rawState as { exponential: boolean; inner: unknown };
    const delegate = state.exponential ? emaDefinition : smaDefinition;
    const stepped = delegate.update(state.inner, candle, params);
    const value = state.exponential
      ? (stepped.values.ema ?? null)
      : (stepped.values.sma ?? null);
    return {
      values: { ma: value },
      state: { exponential: state.exponential, inner: stepped.state },
    };
  },
};

// ── Bollinger Bands ──────────────────────────────────────────────────

interface BollingerState {
  window: number[];
  period: number;
}

const standardDeviation = (values: readonly number[], mean: number): number => {
  if (values.length === 0) return 0;
  let acc = 0;
  for (const value of values) {
    const diff = value - mean;
    acc += diff * diff;
  }
  // Population standard deviation, which is the Bollinger convention.
  return Math.sqrt(acc / values.length);
};

export const bollingerDefinition: IndicatorDefinition = {
  id: 'bollinger',
  name: 'Bollinger Bands',
  description: 'Moving average with standard-deviation envelopes.',
  pane: 'overlay',
  params: [
    { key: 'period', label: 'Period', type: 'number', default: 20, min: 2, max: 200, step: 1 },
    { key: 'deviation', label: 'Deviation', type: 'number', default: 2, min: 0.5, max: 5, step: 0.1 },
    { key: 'source', label: 'Source', type: 'source', default: 'close' },
  ],

  compute(candles, params): IndicatorResult {
    const period = numParam(params, 'period', 20);
    const deviation = numParam(params, 'deviation', 2);
    const source = sourceParam(params);

    const upper: IndicatorPoint[] = [];
    const middle: IndicatorPoint[] = [];
    const lower: IndicatorPoint[] = [];
    const window: number[] = [];

    for (const candle of candles) {
      window.push(priceOf(candle, source));
      if (window.length > period) window.shift();
      if (window.length < period) continue;

      const mean = window.reduce((a, b) => a + b, 0) / period;
      const sd = standardDeviation(window, mean);
      middle.push({ time: candle.time, value: mean });
      upper.push({ time: candle.time, value: mean + deviation * sd });
      lower.push({ time: candle.time, value: mean - deviation * sd });
    }

    return {
      series: [
        { key: 'upper', label: 'Upper', points: upper, color: INDICATOR_COLORS.band, lineWidth: 1, style: 'band' },
        { key: 'middle', label: `BB ${period}`, points: middle, color: INDICATOR_COLORS.primary, lineWidth: 1 },
        { key: 'lower', label: 'Lower', points: lower, color: INDICATOR_COLORS.band, lineWidth: 1, style: 'band' },
      ],
      state: { window: [...window], period } satisfies BollingerState,
    };
  },

  /**
   * O(period) rather than O(n): the standard deviation needs the window,
   * but the window is bounded by the period, not by history length.
   */
  update(rawState, candle, params) {
    const state = rawState as BollingerState;
    const period = numParam(params, 'period', 20);
    const deviation = numParam(params, 'deviation', 2);
    const price = priceOf(candle, sourceParam(params));

    const window = [...state.window, price];
    while (window.length > period) window.shift();

    if (window.length < period) {
      return { values: { upper: null, middle: null, lower: null }, state: { window, period } };
    }

    const mean = window.reduce((a, b) => a + b, 0) / period;
    const sd = standardDeviation(window, mean);

    return {
      values: {
        upper: mean + deviation * sd,
        middle: mean,
        lower: mean - deviation * sd,
      },
      state: { window, period },
    };
  },
};
