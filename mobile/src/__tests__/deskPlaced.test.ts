import { adaptOrder, adaptPosition } from '@/api/trading.api';

/**
 * "Placed by: Desk" — the dealing desk placed an order for the trader (a
 * phone order). The server marks the order (source DESK) and the trades it
 * opened or added to (deskPlaced); the app carries both to the rows.
 */
const order = {
  _id: 'o1', accountId: 'a1', symbol: 'nifty24000ce', side: 'BUY', type: 'MARKET', status: 'FILLED',
  quantity: '75', createdAt: '2026-10-17T05:00:00Z',
} as unknown as Parameters<typeof adaptOrder>[0];
const position = {
  _id: 'p1', accountId: 'a1', symbol: 'xauusd', side: 'BUY', status: 'CLOSED', quantity: '0',
  entryPrice: '2400', openedAt: '2026-10-17T05:00:00Z',
} as unknown as Parameters<typeof adaptPosition>[0];

describe('a desk order and its trade', () => {
  it('an order with source DESK is marked; others are not', () => {
    expect(adaptOrder({ ...order, source: 'DESK' } as typeof order).placedByDesk).toBe(true);
    expect(adaptOrder({ ...order, source: 'MANUAL' } as typeof order).placedByDesk).toBe(false);
    expect(adaptOrder(order).placedByDesk).toBe(false);
  });

  it('a position the server marked deskPlaced is marked', () => {
    expect(adaptPosition({ ...position, deskPlaced: true } as typeof position).placedByDesk).toBe(true);
    expect(adaptPosition(position).placedByDesk).toBe(false);
  });
});
