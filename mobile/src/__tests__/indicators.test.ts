import { getIndicator } from '@/charts/indicators';
import type { Candle } from '@/types/market';

/**
 * Indicator correctness, and the property that matters most for
 * performance: the incremental `update()` path must agree with a full
 * `compute()` (spec 6).
 *
 * If they diverge, indicators slowly drift away from their true values
 * during a long session — the chart looks plausible and is quietly wrong.
 */
const makeCandles = (closes: number[]): Candle[] =>
  closes.map((close, index) => ({
    time: 1_700_000_000 + index * 60,
    open: close - 0.5,
    high: close + 1,
    low: close - 1,
    close,
    volume: 100 + index,
  }));

const CLOSES = [
  10, 11, 12, 11.5, 13, 14, 13.5, 15, 16, 15.5, 17, 18, 17.5, 19, 20, 19.5, 21, 22, 21.5, 23, 24,
  23.5, 25, 26, 25.5, 27, 28, 27.5, 29, 30,
];

describe('SMA', () => {
  const sma = getIndicator('sma');

  it('averages the window once it is full', () => {
    const candles = makeCandles([10, 20, 30, 40]);
    const result = sma.compute(candles, { period: 2, source: 'close' });
    const points = result.series[0]?.points ?? [];
    expect(points).toHaveLength(3);
    expect(points[0]?.value).toBe(15);
    expect(points[2]?.value).toBe(35);
  });

  it('emits nothing before the window fills', () => {
    const result = sma.compute(makeCandles([10, 20]), { period: 5, source: 'close' });
    expect(result.series[0]?.points).toHaveLength(0);
  });

  it('incremental update matches a full recompute', () => {
    const params = { period: 5, source: 'close' };
    const history = makeCandles(CLOSES.slice(0, -1));
    const next = makeCandles(CLOSES)[CLOSES.length - 1] as Candle;

    const partial = sma.compute(history, params);
    const stepped = sma.update(partial.state, next, params);

    const full = sma.compute(makeCandles(CLOSES), params);
    const expected = full.series[0]?.points.at(-1)?.value;

    expect(stepped.values.sma).toBeCloseTo(expected as number, 10);
  });
});

describe('EMA', () => {
  const ema = getIndicator('ema');

  it('seeds from an SMA of the first period', () => {
    const candles = makeCandles([10, 20, 30]);
    const result = ema.compute(candles, { period: 3, source: 'close' });
    expect(result.series[0]?.points[0]?.value).toBe(20);
  });

  it('incremental update matches a full recompute', () => {
    const params = { period: 9, source: 'close' };
    const history = makeCandles(CLOSES.slice(0, -1));
    const next = makeCandles(CLOSES)[CLOSES.length - 1] as Candle;

    const stepped = ema.update(ema.compute(history, params).state, next, params);
    const expected = ema.compute(makeCandles(CLOSES), params).series[0]?.points.at(-1)?.value;

    expect(stepped.values.ema).toBeCloseTo(expected as number, 10);
  });
});

describe('RSI', () => {
  const rsi = getIndicator('rsi');

  it('reports 100 on an unbroken run of gains', () => {
    const candles = makeCandles([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    const value = rsi.compute(candles, { period: 14, source: 'close' }).series[0]?.points.at(-1)
      ?.value;
    expect(value).toBe(100);
  });

  it('stays within 0-100', () => {
    const points = rsi.compute(makeCandles(CLOSES), { period: 14, source: 'close' }).series[0]
      ?.points ?? [];
    for (const point of points) {
      expect(point.value).toBeGreaterThanOrEqual(0);
      expect(point.value).toBeLessThanOrEqual(100);
    }
  });

  it('incremental update matches a full recompute', () => {
    const params = { period: 14, source: 'close' };
    const history = makeCandles(CLOSES.slice(0, -1));
    const next = makeCandles(CLOSES)[CLOSES.length - 1] as Candle;

    const stepped = rsi.update(rsi.compute(history, params).state, next, params);
    const expected = rsi.compute(makeCandles(CLOSES), params).series[0]?.points.at(-1)?.value;

    expect(stepped.values.rsi).toBeCloseTo(expected as number, 8);
  });
});

describe('Bollinger Bands', () => {
  const bollinger = getIndicator('bollinger');

  it('keeps the bands ordered around the mean', () => {
    const result = bollinger.compute(makeCandles(CLOSES), {
      period: 20,
      deviation: 2,
      source: 'close',
    });
    const [upper, middle, lower] = result.series;
    const last = (upper?.points.length ?? 0) - 1;

    expect(upper?.points[last]?.value).toBeGreaterThan(middle?.points[last]?.value as number);
    expect(lower?.points[last]?.value).toBeLessThan(middle?.points[last]?.value as number);
  });

  it('collapses the bands when price is flat', () => {
    const flat = makeCandles(Array.from({ length: 25 }, () => 100));
    const result = bollinger.compute(flat, { period: 20, deviation: 2, source: 'close' });
    const [upper, , lower] = result.series;
    expect(upper?.points.at(-1)?.value).toBeCloseTo(100, 8);
    expect(lower?.points.at(-1)?.value).toBeCloseTo(100, 8);
  });
});

describe('Stochastic', () => {
  const stochastic = getIndicator('stochastic');

  it('returns the neutral 50 when the range is flat rather than dividing by zero', () => {
    const flat = makeCandles(Array.from({ length: 20 }, () => 100)).map((c) => ({
      ...c,
      high: 100,
      low: 100,
    }));
    const value = stochastic.compute(flat, { kPeriod: 14, dPeriod: 3 }).series[0]?.points.at(-1)
      ?.value;
    expect(value).toBe(50);
  });
});

describe('ATR', () => {
  const atr = getIndicator('atr');

  it('is never negative', () => {
    const points = atr.compute(makeCandles(CLOSES), { period: 14 }).series[0]?.points ?? [];
    for (const point of points) expect(point.value).toBeGreaterThanOrEqual(0);
  });

  it('incremental update matches a full recompute', () => {
    const params = { period: 14 };
    const history = makeCandles(CLOSES.slice(0, -1));
    const next = makeCandles(CLOSES)[CLOSES.length - 1] as Candle;

    const stepped = atr.update(atr.compute(history, params).state, next, params);
    const expected = atr.compute(makeCandles(CLOSES), params).series[0]?.points.at(-1)?.value;

    expect(stepped.values.atr).toBeCloseTo(expected as number, 8);
  });
});

describe('MACD', () => {
  const macd = getIndicator('macd');

  it('produces line, signal and histogram', () => {
    const result = macd.compute(makeCandles(CLOSES), {
      fast: 12,
      slow: 26,
      signal: 9,
      source: 'close',
    });
    expect(result.series.map((s) => s.key)).toEqual(['macd', 'signal', 'histogram']);
  });

  it('histogram equals macd minus signal', () => {
    const result = macd.compute(makeCandles(CLOSES), {
      fast: 3,
      slow: 6,
      signal: 3,
      source: 'close',
    });
    const [line, signal, histogram] = result.series;
    const time = histogram?.points.at(-1)?.time;

    const lineValue = line?.points.find((p) => p.time === time)?.value ?? 0;
    const signalValue = signal?.points.find((p) => p.time === time)?.value ?? 0;

    expect(histogram?.points.at(-1)?.value).toBeCloseTo(lineValue - signalValue, 8);
  });
});
