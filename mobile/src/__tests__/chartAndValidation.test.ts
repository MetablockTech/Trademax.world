import { aggregate, bucketStart, foldTick, mergeServerCandle } from '@/charts/candleAggregator';
import { ORDER_MODE, ORDER_SIDE } from '@/constants/trading';
import { validateTicket } from '@/orders/validation';
import type { Candle, Instrument, Quote } from '@/types/market';
import type { AccountBalance } from '@/types/trading';
import { isMultipleOf, roundToStep, spread } from '@/utils/decimal';

const instrument: Instrument = {
  id: 'i1',
  symbol: 'EURUSD',
  name: 'Euro vs US Dollar',
  category: 'FOREX',
  baseCurrency: 'EUR',
  quoteCurrency: 'USD',
  pricePrecision: 5,
  quantityPrecision: 2,
  minOrderSize: '0.01',
  maxOrderSize: '100',
  lotSize: '0.01',
  tickSize: '0.00001',
  tradingEnabled: true,
  marketDataEnabled: true,
  isActive: true,
  exchange: null,
  logoUrl: null,
};

const quote: Quote = {
  symbol: 'EURUSD',
  bid: '1.08420',
  ask: '1.08430',
  last: '1.08425',
  change: '0.0004',
  changePercent: 0.04,
  dayHigh: '1.08600',
  dayLow: '1.08200',
  open: '1.08380',
  previousClose: '1.08385',
  volume: '1000',
  ts: Date.now(),
  direction: 'up',
};

const balance: AccountBalance = {
  accountId: 'acc_1',
  currency: 'USD',
  balance: '10000',
  equity: '10000',
  usedMargin: '0',
  freeMargin: '10000',
  marginLevel: null,
  floatingPnl: '0',
  asOf: Date.now(),
};

const baseTicket = {
  instrument,
  quote,
  marketStatus: 'open' as const,
  side: ORDER_SIDE.BUY,
  orderMode: ORDER_MODE.MARKET,
  volume: '0.10',
  price: '',
  stopLoss: '',
  takeProfit: '',
  leverage: 100,
  balance,
};

// ── Chart data pipeline (spec 5) ────────────────────────────────────

describe('candle bucketing', () => {
  it('floors a timestamp to its bucket', () => {
    const minute = 60_000;
    expect(bucketStart(1_700_000_037, minute)).toBe(1_700_000_000 - (1_700_000_000 % 60) + 0);
    expect(bucketStart(1_700_000_059, minute) % 60).toBe(0);
  });

  it('aggregates OHLC correctly when folding to a coarser timeframe', () => {
    const candles: Candle[] = [
      { time: 0, open: 10, high: 15, low: 9, close: 12, volume: 100 },
      { time: 60, open: 12, high: 20, low: 11, close: 18, volume: 200 },
      { time: 120, open: 18, high: 19, low: 8, close: 9, volume: 50 },
    ];
    const folded = aggregate(candles, 300_000); // 5 minutes

    expect(folded).toHaveLength(1);
    // Open of the first bar, close of the last, extremes across the set.
    expect(folded[0]?.open).toBe(10);
    expect(folded[0]?.close).toBe(9);
    expect(folded[0]?.high).toBe(20);
    expect(folded[0]?.low).toBe(8);
    expect(folded[0]?.volume).toBe(350);
  });
});

describe('foldTick', () => {
  const minute = 60_000;

  it('opens a new bucket at the trade price on all four legs', () => {
    const result = foldTick(null, 1.085, 1_700_000_000_000, minute);
    expect(result.isNewBucket).toBe(true);
    expect(result.candle.open).toBe(1.085);
    expect(result.candle.close).toBe(1.085);
    expect(result.candle.high).toBe(1.085);
    expect(result.candle.low).toBe(1.085);
  });

  it('updates the current bar in place without changing its open', () => {
    const first = foldTick(null, 1.085, 1_700_000_000_000, minute);
    const second = foldTick(first.candle, 1.087, 1_700_000_030_000, minute);

    expect(second.isNewBucket).toBe(false);
    expect(second.candle.time).toBe(first.candle.time);
    expect(second.candle.open).toBe(1.085);
    expect(second.candle.close).toBe(1.087);
    expect(second.candle.high).toBe(1.087);
  });

  it('extends the low without moving the close', () => {
    const first = foldTick(null, 1.085, 1_700_000_000_000, minute);
    const second = foldTick(first.candle, 1.08, 1_700_000_010_000, minute);
    expect(second.candle.low).toBe(1.08);
    expect(second.candle.open).toBe(1.085);
  });

  it('starts a new bucket once the minute rolls over', () => {
    const first = foldTick(null, 1.085, 1_700_000_000_000, minute);
    const next = foldTick(first.candle, 1.09, 1_700_000_065_000, minute);
    expect(next.isNewBucket).toBe(true);
    expect(next.candle.time).toBeGreaterThan(first.candle.time);
    expect(next.candle.open).toBe(1.09);
  });

  it('never rewrites a bar backwards from a late tick', () => {
    // A frame arriving after a reconnect can be older than the live bar.
    // It may widen the range but must not move the close, or the chart
    // would show a close that never happened.
    const current: Candle = { time: 1_700_000_060, open: 1.09, high: 1.091, low: 1.089, close: 1.0905, volume: 0 };
    const late = foldTick(current, 1.2, 1_700_000_000_000, minute);

    expect(late.isNewBucket).toBe(false);
    expect(late.candle.close).toBe(1.0905);
    expect(late.candle.high).toBe(1.2);
  });
});

describe('mergeServerCandle', () => {
  const series: Candle[] = [
    { time: 60, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 },
    { time: 120, open: 1.5, high: 2.5, low: 1.4, close: 2, volume: 20 },
  ];

  it('appends a newer candle', () => {
    const result = mergeServerCandle(series, {
      time: 180,
      open: 2,
      high: 3,
      low: 1.9,
      close: 2.8,
      volume: 5,
    });
    expect(result.appended).toBe(true);
    expect(result.series).toHaveLength(3);
  });

  it('replaces the last candle in place when times match', () => {
    const result = mergeServerCandle(series, {
      time: 120,
      open: 1.5,
      high: 9,
      low: 1.4,
      close: 8,
      volume: 99,
    });
    expect(result.appended).toBe(false);
    expect(result.series).toHaveLength(2);
    // The server's bar wins — it has every trade, the local fold does not.
    expect(result.series[1]?.close).toBe(8);
  });

  it('corrects an earlier bar without appending', () => {
    const result = mergeServerCandle(series, {
      time: 60,
      open: 1,
      high: 7,
      low: 0.5,
      close: 6,
      volume: 11,
    });
    expect(result.appended).toBe(false);
    expect(result.series[0]?.close).toBe(6);
    expect(result.series).toHaveLength(2);
  });
});

// ── Order validation (spec 7) ───────────────────────────────────────

describe('validateTicket', () => {
  it('accepts a well-formed market order', () => {
    expect(validateTicket(baseTicket).canSubmit).toBe(true);
  });

  it('rejects a volume below the minimum', () => {
    const result = validateTicket({ ...baseTicket, volume: '0.001' });
    expect(result.canSubmit).toBe(false);
    expect(result.errors.volume).toMatch(/Minimum volume/);
  });

  it('rejects a volume above the maximum', () => {
    const result = validateTicket({ ...baseTicket, volume: '500' });
    expect(result.errors.volume).toMatch(/Maximum volume/);
  });

  it('rejects a volume that is not a multiple of the lot step', () => {
    const result = validateTicket({ ...baseTicket, volume: '0.015' });
    expect(result.errors.volume).toMatch(/multiple of/);
  });

  it('accepts a volume that floating-point modulo would wrongly reject', () => {
    // 0.3 % 0.1 is 0.09999999999999998 in IEEE-754.
    const result = validateTicket({ ...baseTicket, volume: '0.30' });
    expect(result.errors.volume).toBeUndefined();
  });

  it('blocks trading when the market is closed', () => {
    const result = validateTicket({ ...baseTicket, marketStatus: 'closed' });
    expect(result.canSubmit).toBe(false);
    expect(result.errors.market).toMatch(/closed/i);
  });

  it('blocks trading on a suspended instrument', () => {
    const result = validateTicket({
      ...baseTicket,
      instrument: { ...instrument, tradingEnabled: false },
    });
    expect(result.canSubmit).toBe(false);
  });

  it('warns rather than blocks when prices are unavailable', () => {
    // Losing the feed must not stop a trader from closing risk.
    const result = validateTicket({ ...baseTicket, marketStatus: 'unknown', quote: null });
    expect(result.canSubmit).toBe(true);
    expect(result.warnings.market).toBeDefined();
  });

  it('rejects a buy stop loss placed above entry', () => {
    const result = validateTicket({
      ...baseTicket,
      orderMode: ORDER_MODE.LIMIT,
      price: '1.08000',
      stopLoss: '1.09000',
    });
    expect(result.errors.stopLoss).toMatch(/below the entry/);
  });

  it('rejects a sell take profit placed above entry', () => {
    const result = validateTicket({
      ...baseTicket,
      side: ORDER_SIDE.SELL,
      orderMode: ORDER_MODE.LIMIT,
      price: '1.08000',
      takeProfit: '1.09000',
    });
    expect(result.errors.takeProfit).toMatch(/below the entry/);
  });

  it('warns on an off-tick price but never rounds it', () => {
    // Reporting is correct; silently snapping the price would be the
    // repricing the exact-price rule forbids.
    const result = validateTicket({
      ...baseTicket,
      orderMode: ORDER_MODE.LIMIT,
      price: '1.084257',
    });
    expect(result.warnings.price).toMatch(/multiple of/);
    expect(result.canSubmit).toBe(true);
  });

  it('warns but does not block when estimated margin exceeds free margin', () => {
    const result = validateTicket({
      ...baseTicket,
      volume: '100',
      balance: { ...balance, freeMargin: '1' },
    });
    expect(result.warnings.margin).toBeDefined();
    // The server owns the margin decision, so the client does not refuse.
    expect(result.errors.margin).toBeUndefined();
  });
});

// ── Decimal helpers ─────────────────────────────────────────────────

describe('decimal helpers', () => {
  it('detects exact multiples in integer space', () => {
    expect(isMultipleOf('0.30', '0.01')).toBe(true);
    expect(isMultipleOf('0.30', '0.1')).toBe(true);
    expect(isMultipleOf('0.015', '0.01')).toBe(false);
  });

  it('rounds to a step at the step precision', () => {
    expect(roundToStep(1.0842567, '0.00001')).toBe('1.08426');
    expect(roundToStep(0.237, '0.01')).toBe('0.24');
  });

  it('computes spread in points', () => {
    const result = spread('1.08420', '1.08430', 5);
    expect(result?.points).toBeCloseTo(10, 1);
  });

  it('returns null when one side of the book is missing', () => {
    // A zero spread against an absent ask would imply a tighter market
    // than exists.
    expect(spread('1.08420', null, 5)).toBeNull();
  });
});
