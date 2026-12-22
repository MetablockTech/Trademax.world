import type { Candle } from '@/types/market';

import { INDICATOR_COLORS } from './trend';
import {
  numParam,
  type IndicatorDefinition,
  type IndicatorPoint,
  type IndicatorResult,
} from './types';

interface AtrState {
  atr: number | null;
  previousClose: number | null;
  count: number;
  seedSum: number;
  period: number;
}

/**
 * True Range.
 *
 * The gap terms matter: on a market that opens away from the previous
 * close, high-minus-low alone understates the move a stop would actually
 * have had to survive, which is exactly what ATR is used to size.
 */
export const trueRange = (candle: Candle, previousClose: number | null): number => {
  const highLow = candle.high - candle.low;
  if (previousClose === null) return highLow;
  return Math.max(
    highLow,
    Math.abs(candle.high - previousClose),
    Math.abs(candle.low - previousClose),
  );
};

/** Average True Range, Wilder-smoothed. */
export const atrDefinition: IndicatorDefinition = {
  id: 'atr',
  name: 'Average True Range',
  description: 'Average volatility over N bars, in price units.',
  pane: 'separate',
  params: [
    { key: 'period', label: 'Period', type: 'number', default: 14, min: 2, max: 100, step: 1 },
  ],

  compute(candles, params): IndicatorResult {
    const period = numParam(params, 'period', 14);
    const points: IndicatorPoint[] = [];

    let previousClose: number | null = null;
    let atr: number | null = null;
    let seedSum = 0;
    let count = 0;

    for (const candle of candles) {
      const tr = trueRange(candle, previousClose);
      previousClose = candle.close;
      count += 1;

      if (atr === null) {
        seedSum += tr;
        if (count === period) {
          atr = seedSum / period;
          points.push({ time: candle.time, value: atr });
        }
        continue;
      }

      atr = (atr * (period - 1) + tr) / period;
      points.push({ time: candle.time, value: atr });
    }

    return {
      series: [
        { key: 'atr', label: `ATR ${period}`, points, color: INDICATOR_COLORS.negative, lineWidth: 1.5 },
      ],
      state: { atr, previousClose, count, seedSum, period } satisfies AtrState,
    };
  },

  /** O(1): one smoothed average carried forward. */
  update(rawState, candle, params) {
    const state = rawState as AtrState;
    const period = numParam(params, 'period', 14);
    const tr = trueRange(candle, state.previousClose);
    const count = state.count + 1;

    if (state.atr === null) {
      const seedSum = state.seedSum + tr;
      if (count < period) {
        return {
          values: { atr: null },
          state: { ...state, previousClose: candle.close, count, seedSum },
        };
      }
      const seeded = seedSum / period;
      return {
        values: { atr: seeded },
        state: { atr: seeded, previousClose: candle.close, count, seedSum, period },
      };
    }

    const atr = (state.atr * (period - 1) + tr) / period;
    return {
      values: { atr },
      state: { ...state, atr, previousClose: candle.close, count },
    };
  },
};
