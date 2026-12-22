import { tradingApi } from '@/api/trading.api';
import { usePositionsStore } from '@/store/positionsStore';
import type { Position } from '@/types/trading';

jest.mock('@/api/trading.api', () => ({
  tradingApi: {
    positions: jest.fn(),
    closePosition: jest.fn(),
    modifyPosition: jest.fn(),
  },
}));

jest.mock('@/services/snapshotCache', () => ({
  snapshotCache: {
    save: jest.fn().mockResolvedValue(undefined),
    load: jest.fn().mockResolvedValue(null),
    clear: jest.fn().mockResolvedValue(undefined),
  },
}));

const position: Position = {
  id: 'pos_1',
  accountId: 'acc_1',
  symbol: 'BTCUSD',
  side: 'BUY',
  status: 'OPEN',
  quantity: '0.10',
  closedQuantity: '0',
  entryPrice: '104500',
  currentPrice: '104700',
  stopLoss: null,
  takeProfit: null,
  leverage: 100,
  margin: '104.5',
  unrealizedPnl: '20',
  realizedPnl: '0',
  commission: '0',
  swap: '0',
  openedAt: new Date().toISOString(),
};

const mockPositions = tradingApi.positions as jest.MockedFunction<typeof tradingApi.positions>;

/**
 * The position-preservation contract (spec 12).
 *
 * The scenario from the spec, encoded: a trader is long 0.10 BTCUSD at
 * 104500 showing +20. The link dies. The book must still say 0.10 BTCUSD
 * — never "no positions", never a zeroed P&L.
 */
describe('positions store preservation', () => {
  beforeEach(() => {
    usePositionsStore.getState().reset();
    jest.clearAllMocks();
  });

  it('holds positions when a refetch fails', async () => {
    mockPositions.mockResolvedValueOnce([position]);
    await usePositionsStore.getState().fetch('acc_1');
    expect(usePositionsStore.getState().positions).toHaveLength(1);
    expect(usePositionsStore.getState().status).toBe('live');

    mockPositions.mockRejectedValueOnce(new Error('Network Error'));
    await usePositionsStore.getState().fetch('acc_1');

    const state = usePositionsStore.getState();
    expect(state.positions).toHaveLength(1);
    expect(state.positions[0]?.quantity).toBe('0.10');
    expect(state.positions[0]?.unrealizedPnl).toBe('20');
    expect(state.status).toBe('stale');
  });

  it('never presents a failure as an empty book', async () => {
    mockPositions.mockResolvedValueOnce([position]);
    await usePositionsStore.getState().fetch('acc_1');

    for (let attempt = 0; attempt < 5; attempt += 1) {
      mockPositions.mockRejectedValueOnce(new Error('timeout'));
      await usePositionsStore.getState().fetch('acc_1');
      expect(usePositionsStore.getState().positions).toHaveLength(1);
    }
  });

  it('marks stale on disconnect without touching the list', async () => {
    mockPositions.mockResolvedValueOnce([position]);
    await usePositionsStore.getState().fetch('acc_1');

    usePositionsStore.getState().markStale();

    expect(usePositionsStore.getState().status).toBe('stale');
    expect(usePositionsStore.getState().positions).toHaveLength(1);
  });

  it('replaces state only on a successful fetch', async () => {
    mockPositions.mockResolvedValueOnce([position]);
    await usePositionsStore.getState().fetch('acc_1');
    const firstConfirmedAt = usePositionsStore.getState().lastConfirmedAt;
    expect(firstConfirmedAt).toBeGreaterThan(0);

    mockPositions.mockRejectedValueOnce(new Error('offline'));
    await usePositionsStore.getState().fetch('acc_1');
    // A failure must not advance the confirmation timestamp, or the UI
    // would claim data is fresher than it is.
    expect(usePositionsStore.getState().lastConfirmedAt).toBe(firstConfirmedAt);

    // An authoritative empty list IS applied — the trader really is flat.
    mockPositions.mockResolvedValueOnce([]);
    await usePositionsStore.getState().fetch('acc_1');
    expect(usePositionsStore.getState().positions).toHaveLength(0);
    expect(usePositionsStore.getState().status).toBe('live');
  });

  it('keeps showing a closed-then-reopened book correctly across a reconnect', async () => {
    mockPositions.mockResolvedValueOnce([position]);
    await usePositionsStore.getState().fetch('acc_1');

    usePositionsStore.getState().markStale();
    expect(usePositionsStore.getState().status).toBe('stale');

    const updated: Position = { ...position, quantity: '0.05', unrealizedPnl: '11' };
    mockPositions.mockResolvedValueOnce([updated]);
    await usePositionsStore.getState().fetch('acc_1');

    const state = usePositionsStore.getState();
    expect(state.status).toBe('live');
    expect(state.positions[0]?.quantity).toBe('0.05');
  });
});
