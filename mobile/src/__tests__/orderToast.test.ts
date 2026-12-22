import { describeOrder } from '@/utils/orderMessage';
import { ORDER_SIDE, ORDER_STATUS } from '@/constants/trading';
import type { Order } from '@/types/trading';

/**
 * The toast is the only thing a trader sees after the ticket closes, so what
 * it claims IS what they believe happened. These tests exist because the
 * dangerous failure here is not a crash — it is a cheerful "order placed" on
 * an order the broker refused.
 */
const order = (over: Partial<Order> = {}): Order => ({
  id: 'ord_000000000012345678',
  accountId: 'acc_1',
  symbol: 'EURUSD',
  side: ORDER_SIDE.BUY,
  type: 'MARKET',
  status: ORDER_STATUS.FILLED,
  quantity: '0.01',
  filledQuantity: '0.01',
  price: null,
  stopPrice: null,
  averageFillPrice: '1.15388',
  stopLoss: null,
  takeProfit: null,
  leverage: 100,
  createdAt: '2026-09-14T10:02:00.000Z',
  updatedAt: '2026-09-14T10:02:00.000Z',
  ...over,
});

describe('describeOrder', () => {
  it('names the side, size and symbol on every status', () => {
    const statuses = [
      ORDER_STATUS.FILLED,
      ORDER_STATUS.PENDING,
      ORDER_STATUS.OPEN,
      ORDER_STATUS.PARTIALLY_FILLED,
      ORDER_STATUS.REJECTED,
      ORDER_STATUS.CANCELLED,
      ORDER_STATUS.EXPIRED,
    ] as const;

    for (const status of statuses) {
      const spec = describeOrder(order({ status }));
      expect(spec.title).toContain('Buy');
      expect(spec.title).toContain('0.01');
      expect(spec.title).toContain('EURUSD');
    }
  });

  it('says FILLED only when the order actually filled', () => {
    expect(describeOrder(order({ status: ORDER_STATUS.FILLED })).title).toContain('filled');

    // The ones that must NOT read as a fill.
    for (const status of [ORDER_STATUS.PENDING, ORDER_STATUS.OPEN] as const) {
      const spec = describeOrder(order({ status, averageFillPrice: null }));
      expect(spec.title).toContain('working');
      expect(spec.title).not.toContain('— filled');
    }
  });

  it('carries the fill price when there is one', () => {
    const spec = describeOrder(order({ status: ORDER_STATUS.FILLED, averageFillPrice: '1.15388' }));
    expect(spec.message).toContain('1.15388');
  });

  it('shows the rejection reason verbatim', () => {
    const spec = describeOrder(
      order({ status: ORDER_STATUS.REJECTED, rejectReason: 'No reference price for market order' }),
    );
    expect(spec.tone).toBe('down');
    expect(spec.title).toContain('rejected');
    expect(spec.message).toBe('No reference price for market order');
  });

  it('does not invent a reason when none was given', () => {
    const spec = describeOrder(order({ status: ORDER_STATUS.REJECTED, rejectReason: null }));
    expect(spec.message).toContain('No reason was given');
  });

  it('does not blame a broker for a platform order', () => {
    // An order carrying no `destination` executes on the platform. The old
    // wording — "The broker gave no reason" — sent people looking at a broker
    // that was not involved, for a reason the adapter had dropped: it read
    // `rejectReason` while the server sends `rejectionReason`, so it was
    // ALWAYS null.
    const spec = describeOrder(order({ status: ORDER_STATUS.REJECTED, rejectReason: null }));
    expect(String(spec.message).toLowerCase()).not.toContain('broker');
    expect(spec.title).not.toContain('·');
  });

  it("names the trader's broker when the order was routed to one", () => {
    // Whose account it landed in is the first thing to read — the web toast
    // says "… · Binance" for the same reason.
    const filled = describeOrder(order({ status: ORDER_STATUS.FILLED }), 'Binance');
    expect(filled.title).toContain('· Binance');
    const rejected = describeOrder(
      order({ status: ORDER_STATUS.REJECTED, rejectReason: 'Insufficient balance' }),
      'Binance',
    );
    expect(rejected.title).toContain('· Binance');
    expect(rejected.message).toBe('Insufficient balance');
  });

  it('says why the SYSTEM cancelled a pending order', () => {
    // Different field and different meaning from a rejection, and it was not
    // carried through at all.
    const spec = describeOrder(
      order({ status: ORDER_STATUS.CANCELLED, cancelReason: 'INSTRUMENT_DISABLED' }),
    );
    expect(spec.message).toContain('INSTRUMENT_DISABLED');
  });

  it('states both numbers on a partial fill, so the shortfall is visible', () => {
    const spec = describeOrder(
      order({ status: ORDER_STATUS.PARTIALLY_FILLED, quantity: '1.00', filledQuantity: '0.40' }),
    );
    expect(spec.tone).toBe('warning');
    expect(spec.message).toContain('0.40');
    expect(spec.message).toContain('1.00');
  });

  it('gives a working order its trigger price', () => {
    const spec = describeOrder(
      order({ status: ORDER_STATUS.PENDING, type: 'LIMIT', price: '1.15000', averageFillPrice: null }),
    );
    expect(spec.message).toContain('limit');
    expect(spec.message).toContain('1.15000');
  });

  it('reaches for stopPrice when there is no limit price', () => {
    const spec = describeOrder(
      order({
        status: ORDER_STATUS.PENDING,
        type: 'STOP',
        price: null,
        stopPrice: '1.16000',
        averageFillPrice: null,
      }),
    );
    expect(spec.message).toContain('1.16000');
  });

  it('labels a sell as a sell', () => {
    expect(describeOrder(order({ side: ORDER_SIDE.SELL })).title).toContain('Sell');
  });

  it('ends every message with a traceable order reference', () => {
    // Rejections are the exception: there the reason is the whole message.
    const spec = describeOrder(order({ status: ORDER_STATUS.FILLED }));
    expect(spec.message).toContain('12345678');
  });
});
