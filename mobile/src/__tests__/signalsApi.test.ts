/**
 * Signals & Analysis adapters — what /api/signals and
 * /api/signals/technicals/:symbol send, made safe for the screen.
 */
import { toSignal, toTechnicals } from '@/api/signals.api';

describe('signals adapters', () => {
  it('reads a server signal, numbers from strings, unknown status → ACTIVE', () => {
    const s = toSignal({
      _id: 'a1', symbol: 'EURUSD', side: 'SELL', entry: '1.1', stopLoss: 1.11, targets: [1.09, '1.08', null],
      targetsHit: 1, status: 'TARGET_HIT', livePrice: null, closePrice: 1.08, movePct: '1.82', precision: 5,
      createdAt: '2026-11-24T10:00:00Z', source: 'TECHNICAL',
    });
    expect(s).toMatchObject({
      id: 'a1', side: 'SELL', entry: 1.1, stopLoss: 1.11, targets: [1.09, 1.08], targetsHit: 1,
      status: 'TARGET_HIT', closePrice: 1.08, movePct: 1.82, precision: 5, source: 'TECHNICAL', expiresAt: null,
    });
    expect(toSignal({ status: 'WHATEVER', side: 'X' })).toMatchObject({ status: 'ACTIVE', side: 'BUY', targets: [], precision: 2 });
  });

  it('reads a technical reading, and an insufficient one', () => {
    const t = toTechnicals({
      symbol: 'EURUSD', timeframe: '4h', insufficient: false, price: 1.1,
      summary: { rating: 'STRONG_BUY', buy: 12, sell: 1, neutral: 3 },
      oscillators: { rating: 'BUY', buy: 3, sell: 1, neutral: 2, items: [{ name: 'RSI (14)', value: 61.2, action: 'NEUTRAL' }] },
      movingAverages: { rating: 'STRONG_BUY', buy: 9, sell: 0, neutral: 1, items: [] },
      pivots: { pivot: 1.1, r1: 1.11, s1: 1.09 },
      setup: { side: 'BUY', entry: 1.1, stopLoss: 1.095, targets: [1.105, 1.11, 1.115], basis: 'x' },
    });
    expect(t.summary?.rating).toBe('STRONG_BUY');
    expect(t.oscillators?.items[0]).toEqual({ name: 'RSI (14)', value: 61.2, action: 'NEUTRAL' });
    expect(t.pivots?.r2).toBeNull();
    expect(t.setup?.targets).toEqual([1.105, 1.11, 1.115]);

    const none = toTechnicals({ symbol: 'XYZ', insufficient: true, message: 'Not enough 1w price history' });
    expect(none).toMatchObject({ insufficient: true, message: 'Not enough 1w price history', summary: null, setup: null });
  });
});
