import type { Candle } from '@/types/market';

import { INDICATOR_COLORS, computeEma } from './trend';
import {
  numParam,
  priceOf,
  sourceParam,
  type IndicatorDefinition,
  type IndicatorPoint,
  type IndicatorResult,
} from './types';

// ── Relative Strength Index ──────────────────────────────────────────

interface RsiState {
  avgGain: number;
  avgLoss: number;
  previousClose: number | null;
  count: number;
  period: number;
}

/**
 * Wilder's RSI.
 *
 * Wilder's smoothing (not a plain average) is what makes this agree with
 * every other platform's RSI — a simple moving average of gains gives
 * visibly different values and would have a trader comparing a level here
 * against a level somewhere else and acting on the gap.
 */
export const rsiDefinition: IndicatorDefinition = {
  id: 'rsi',
  name: 'Relative Strength Index',
  description: 'Momentum oscillator bounded 0-100.',
  pane: 'separate',
  scale: { min: 0, max: 100 },
  levels: [30, 70],
  params: [
    { key: 'period', label: 'Period', type: 'number', default: 14, min: 2, max: 100, step: 1 },
    { key: 'source', label: 'Source', type: 'source', default: 'close' },
  ],

  compute(candles, params): IndicatorResult {
    const period = numParam(params, 'period', 14);
    const source = sourceParam(params);
    const points: IndicatorPoint[] = [];

    let avgGain = 0;
    let avgLoss = 0;
    let previousClose: number | null = null;
    let count = 0;

    for (const candle of candles) {
      const price = priceOf(candle, source);

      if (previousClose === null) {
        previousClose = price;
        continue;
      }

      const change = price - previousClose;
      const gain = change > 0 ? change : 0;
      const loss = change < 0 ? -change : 0;
      previousClose = price;
      count += 1;

      if (count <= period) {
        // Seed with the simple mean of the first `period` changes.
        avgGain += gain / period;
        avgLoss += loss / period;
        if (count < period) continue;
      } else {
        avgGain = (avgGain * (period - 1) + gain) / period;
        avgLoss = (avgLoss * (period - 1) + loss) / period;
      }

      // All-gains stretches divide by zero; RSI is 100 by definition there.
      const rsi = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
      points.push({ time: candle.time, value: rsi });
    }

    return {
      series: [
        { key: 'rsi', label: `RSI ${period}`, points, color: INDICATOR_COLORS.tertiary, lineWidth: 1.5 },
      ],
      state: { avgGain, avgLoss, previousClose, count, period } satisfies RsiState,
    };
  },

  /** O(1): two smoothed averages carried forward. */
  update(rawState, candle, params) {
    const state = rawState as RsiState;
    const period = numParam(params, 'period', 14);
    const price = priceOf(candle, sourceParam(params));

    if (state.previousClose === null) {
      return { values: { rsi: null }, state: { ...state, previousClose: price } };
    }

    const change = price - state.previousClose;
    const gain = change > 0 ? change : 0;
    const loss = change < 0 ? -change : 0;
    const count = state.count + 1;

    let { avgGain, avgLoss } = state;
    if (count <= period) {
      avgGain += gain / period;
      avgLoss += loss / period;
    } else {
      avgGain = (avgGain * (period - 1) + gain) / period;
      avgLoss = (avgLoss * (period - 1) + loss) / period;
    }

    const ready = count >= period;
    const rsi = !ready ? null : avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

    return {
      values: { rsi },
      state: { avgGain, avgLoss, previousClose: price, count, period },
    };
  },
};

// ── MACD ─────────────────────────────────────────────────────────────

interface MacdState {
  fast: number | null;
  slow: number | null;
  signal: number | null;
  fastMultiplier: number;
  slowMultiplier: number;
  signalMultiplier: number;
  count: number;
}

export const macdDefinition: IndicatorDefinition = {
  id: 'macd',
  name: 'MACD',
  description: 'Fast EMA minus slow EMA, with a signal line and histogram.',
  pane: 'separate',
  params: [
    { key: 'fast', label: 'Fast', type: 'number', default: 12, min: 2, max: 100, step: 1 },
    { key: 'slow', label: 'Slow', type: 'number', default: 26, min: 3, max: 200, step: 1 },
    { key: 'signal', label: 'Signal', type: 'number', default: 9, min: 2, max: 100, step: 1 },
    { key: 'source', label: 'Source', type: 'source', default: 'close' },
  ],

  compute(candles, params): IndicatorResult {
    const fastPeriod = numParam(params, 'fast', 12);
    const slowPeriod = numParam(params, 'slow', 26);
    const signalPeriod = numParam(params, 'signal', 9);
    const source = sourceParam(params);

    const fast = computeEma(candles, fastPeriod, source);
    const slow = computeEma(candles, slowPeriod, source);

    // The MACD line only exists where BOTH EMAs do, so index the faster
    // series by time rather than assuming aligned array positions.
    const fastByTime = new Map(fast.points.map((p) => [p.time, p.value]));

    const macdLine: IndicatorPoint[] = [];
    for (const point of slow.points) {
      const fastValue = fastByTime.get(point.time);
      if (fastValue === undefined) continue;
      macdLine.push({ time: point.time, value: fastValue - point.value });
    }

    // The signal line is an EMA of the MACD line, so reuse the same
    // routine by presenting the MACD values as pseudo-candles.
    const asCandles: Candle[] = macdLine.map((p) => ({
      time: p.time,
      open: p.value,
      high: p.value,
      low: p.value,
      close: p.value,
      volume: 0,
    }));
    const signal = computeEma(asCandles, signalPeriod, 'close');
    const signalByTime = new Map(signal.points.map((p) => [p.time, p.value]));

    const histogram: IndicatorPoint[] = [];
    for (const point of macdLine) {
      const signalValue = signalByTime.get(point.time);
      if (signalValue === undefined) continue;
      histogram.push({ time: point.time, value: point.value - signalValue });
    }

    return {
      series: [
        { key: 'macd', label: 'MACD', points: macdLine, color: INDICATOR_COLORS.primary, lineWidth: 1.5 },
        { key: 'signal', label: 'Signal', points: signal.points, color: INDICATOR_COLORS.secondary, lineWidth: 1.5 },
        { key: 'histogram', label: 'Histogram', points: histogram, color: INDICATOR_COLORS.band, style: 'histogram' },
      ],
      state: {
        fast: fast.state.previous,
        slow: slow.state.previous,
        signal: signal.state.previous,
        fastMultiplier: 2 / (fastPeriod + 1),
        slowMultiplier: 2 / (slowPeriod + 1),
        signalMultiplier: 2 / (signalPeriod + 1),
        count: candles.length,
      } satisfies MacdState,
    };
  },

  /** O(1): three EMAs stepped forward. */
  update(rawState, candle, params) {
    const state = rawState as MacdState;
    const price = priceOf(candle, sourceParam(params));

    if (state.fast === null || state.slow === null) {
      return { values: { macd: null, signal: null, histogram: null }, state };
    }

    const fast = (price - state.fast) * state.fastMultiplier + state.fast;
    const slow = (price - state.slow) * state.slowMultiplier + state.slow;
    const macd = fast - slow;
    const signal =
      state.signal === null ? macd : (macd - state.signal) * state.signalMultiplier + state.signal;

    return {
      values: { macd, signal, histogram: macd - signal },
      state: { ...state, fast, slow, signal, count: state.count + 1 },
    };
  },
};

// ── Stochastic Oscillator ────────────────────────────────────────────

interface StochasticState {
  highs: number[];
  lows: number[];
  kHistory: number[];
  kPeriod: number;
  dPeriod: number;
}

export const stochasticDefinition: IndicatorDefinition = {
  id: 'stochastic',
  name: 'Stochastic Oscillator',
  description: 'Close relative to the recent high-low range.',
  pane: 'separate',
  scale: { min: 0, max: 100 },
  levels: [20, 80],
  params: [
    { key: 'kPeriod', label: '%K Period', type: 'number', default: 14, min: 2, max: 100, step: 1 },
    { key: 'dPeriod', label: '%D Period', type: 'number', default: 3, min: 1, max: 50, step: 1 },
  ],

  compute(candles, params): IndicatorResult {
    const kPeriod = numParam(params, 'kPeriod', 14);
    const dPeriod = numParam(params, 'dPeriod', 3);

    const kPoints: IndicatorPoint[] = [];
    const dPoints: IndicatorPoint[] = [];
    const highs: number[] = [];
    const lows: number[] = [];
    const kHistory: number[] = [];

    for (const candle of candles) {
      highs.push(candle.high);
      lows.push(candle.low);
      if (highs.length > kPeriod) highs.shift();
      if (lows.length > kPeriod) lows.shift();
      if (highs.length < kPeriod) continue;

      const highest = Math.max(...highs);
      const lowest = Math.min(...lows);
      const range = highest - lowest;
      // A flat range means every close sits at the same relative point;
      // 50 is the neutral reading rather than a divide-by-zero.
      const k = range === 0 ? 50 : ((candle.close - lowest) / range) * 100;

      kPoints.push({ time: candle.time, value: k });
      kHistory.push(k);
      if (kHistory.length > dPeriod) kHistory.shift();
      if (kHistory.length === dPeriod) {
        dPoints.push({
          time: candle.time,
          value: kHistory.reduce((a, b) => a + b, 0) / dPeriod,
        });
      }
    }

    return {
      series: [
        { key: 'k', label: '%K', points: kPoints, color: INDICATOR_COLORS.primary, lineWidth: 1.5 },
        { key: 'd', label: '%D', points: dPoints, color: INDICATOR_COLORS.secondary, lineWidth: 1.5 },
      ],
      state: { highs: [...highs], lows: [...lows], kHistory: [...kHistory], kPeriod, dPeriod },
    };
  },

  update(rawState, candle, params) {
    const state = rawState as StochasticState;
    const kPeriod = numParam(params, 'kPeriod', 14);
    const dPeriod = numParam(params, 'dPeriod', 3);

    const highs = [...state.highs, candle.high];
    const lows = [...state.lows, candle.low];
    while (highs.length > kPeriod) highs.shift();
    while (lows.length > kPeriod) lows.shift();

    if (highs.length < kPeriod) {
      return { values: { k: null, d: null }, state: { ...state, highs, lows } };
    }

    const highest = Math.max(...highs);
    const lowest = Math.min(...lows);
    const range = highest - lowest;
    const k = range === 0 ? 50 : ((candle.close - lowest) / range) * 100;

    const kHistory = [...state.kHistory, k];
    while (kHistory.length > dPeriod) kHistory.shift();
    const d =
      kHistory.length === dPeriod
        ? kHistory.reduce((a, b) => a + b, 0) / dPeriod
        : null;

    return { values: { k, d }, state: { highs, lows, kHistory, kPeriod, dPeriod } };
  },
};
