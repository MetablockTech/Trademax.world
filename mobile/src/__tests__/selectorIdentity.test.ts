jest.mock('@/services/snapshotCache', () => ({
  snapshotCache: {
    save: jest.fn().mockResolvedValue(undefined),
    load: jest.fn().mockResolvedValue(null),
    clear: jest.fn().mockResolvedValue(undefined),
  },
}));

import { shallow } from 'zustand/shallow';

import { selectPositionsForSymbol, usePositionsStore } from '@/store/positionsStore';
import type { Position } from '@/types/trading';

/**
 * Selectors that BUILD a value, and the identity trap behind them.
 *
 * zustand v5 hands a selector's result to useSyncExternalStore, which compares
 * snapshots with Object.is. A selector that filters or maps returns a new array
 * every call, so React sees "changed" on every render, re-renders, gets another
 * new array, and the screen dies with "Maximum update depth exceeded".
 *
 * That is not hypothetical: opening any instrument from the Quotes tab crashed
 * exactly this way, because InstrumentDetailScreen read
 * `usePositionsStore(selectPositionsForSymbol(sym))` with no shallow compare.
 *
 * These tests pin the two halves of the rule: the selector really does return
 * a fresh reference (so a bare call site WILL loop), and a shallow compare
 * really does call it unchanged (so wrapping it fixes the loop).
 */

const position = (id: string, symbol: string): Position => ({
  id,
  accountId: 'a1',
  symbol,
  side: 'BUY',
  status: 'OPEN',
  quantity: '0.01',
  closedQuantity: '0',
  entryPrice: '1.1',
  currentPrice: '1.1',
  stopLoss: null,
  takeProfit: null,
  leverage: 1,
  margin: '0',
  unrealizedPnl: '0',
  realizedPnl: '0',
  commission: '0',
  swap: '0',
  openedAt: '2026-09-14T11:00:00.000Z',
} as Position);

describe('selectPositionsForSymbol — why the call site needs useShallow', () => {
  beforeEach(() => {
    usePositionsStore.setState({
      positions: [position('p1', 'EURUSD'), position('p2', 'GBPUSD')],
    });
  });

  it('picks only that symbol', () => {
    const rows = selectPositionsForSymbol('EURUSD')(usePositionsStore.getState());
    expect(rows.map((p) => p.id)).toEqual(['p1']);
  });

  it('returns a NEW array every call, even with nothing changed', () => {
    // This is the whole hazard. If this ever starts passing by identity, the
    // useShallow at the call site is no longer load-bearing — but until then,
    // removing it brings the crash straight back.
    const state = usePositionsStore.getState();
    const a = selectPositionsForSymbol('EURUSD')(state);
    const b = selectPositionsForSymbol('EURUSD')(state);
    expect(a).not.toBe(b);
    expect(a).toEqual(b);
  });

  it('a shallow compare sees those two arrays as unchanged', () => {
    // Which is what stops the re-render loop.
    const state = usePositionsStore.getState();
    const a = selectPositionsForSymbol('EURUSD')(state);
    const b = selectPositionsForSymbol('EURUSD')(state);
    expect(shallow(a, b)).toBe(true);
  });

  it('a shallow compare still notices a position arriving', () => {
    const before = selectPositionsForSymbol('EURUSD')(usePositionsStore.getState());
    usePositionsStore.setState({
      positions: [...usePositionsStore.getState().positions, position('p3', 'EURUSD')],
    });
    const after = selectPositionsForSymbol('EURUSD')(usePositionsStore.getState());

    expect(shallow(before, after)).toBe(false);
    expect(after).toHaveLength(2);
  });

  it('a shallow compare notices a position closing', () => {
    const before = selectPositionsForSymbol('EURUSD')(usePositionsStore.getState());
    usePositionsStore.setState({ positions: [position('p2', 'GBPUSD')] });
    const after = selectPositionsForSymbol('EURUSD')(usePositionsStore.getState());

    expect(shallow(before, after)).toBe(false);
    expect(after).toEqual([]);
  });

  it('is empty rather than undefined for a symbol with nothing open', () => {
    expect(selectPositionsForSymbol('USDJPY')(usePositionsStore.getState())).toEqual([]);
  });
});
