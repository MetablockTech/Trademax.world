import { serialiseOrder } from '@/api/trading.api';
import { ORDER_MODE, ORDER_SIDE } from '@/constants/trading';
import type { PlaceOrderRequest } from '@/types/trading';

/**
 * Regression tests for the exact-price guarantee (spec 7).
 *
 * These exist because the failure they guard against is silent. An order
 * repriced by a float round-trip still succeeds, still returns a fill, and
 * looks entirely normal — the trader only finds out when they reconcile.
 * So the invariant is pinned here rather than trusted to review.
 */
const base: PlaceOrderRequest = {
  accountId: 'acc_1',
  symbol: 'BTCUSD',
  side: ORDER_SIDE.BUY,
  orderMode: ORDER_MODE.LIMIT,
  quantity: '0.10',
  idempotencyKey: 'key_1',
};

describe('serialiseOrder', () => {
  it('sends the limit price exactly as entered', () => {
    const body = serialiseOrder({ ...base, price: '122500' });
    expect(body.price).toBe('122500');
  });

  it('preserves decimals that a float round-trip would corrupt', () => {
    // Number('122500.10') -> 122500.1, and 0.1 + 0.2 style drift is what
    // turns a clean limit into an odd one on the exchange's book.
    const body = serialiseOrder({ ...base, price: '122500.10' });
    expect(body.price).toBe('122500.10');
    expect(body.price).not.toBe(122500.1);
  });

  it('preserves high-precision crypto prices', () => {
    const body = serialiseOrder({ ...base, price: '0.000000012345678' });
    expect(body.price).toBe('0.000000012345678');
  });

  it('preserves trailing zeros', () => {
    const body = serialiseOrder({ ...base, price: '1.10000' });
    expect(body.price).toBe('1.10000');
  });

  it('never substitutes a market price for a missing limit price', () => {
    const body = serialiseOrder({ ...base, price: '' });
    expect(body.price).toBeUndefined();
  });

  it('omits price entirely for market orders', () => {
    const body = serialiseOrder({
      ...base,
      orderMode: ORDER_MODE.MARKET,
      price: '122500',
    });
    expect(body.price).toBeUndefined();
    expect(body.orderMode).toBe('MARKET');
  });

  it('passes stop loss and take profit through unchanged', () => {
    const body = serialiseOrder({
      ...base,
      price: '122500',
      stopLoss: '121999.99',
      takeProfit: '123000.01',
    });
    expect(body.stopLoss).toBe('121999.99');
    expect(body.takeProfit).toBe('123000.01');
  });

  it('keeps quantity as a string', () => {
    const body = serialiseOrder({ ...base, quantity: '0.010', price: '1' });
    expect(body.quantity).toBe('0.010');
  });

  it('carries an idempotency key so a double tap cannot open two positions', () => {
    const body = serialiseOrder({ ...base, price: '1' });
    expect(body.idempotencyKey).toBe('key_1');
  });

  it('uppercases the symbol without touching any price field', () => {
    const body = serialiseOrder({ ...base, symbol: 'btcusd', price: '122500.10' });
    expect(body.symbol).toBe('BTCUSD');
    expect(body.price).toBe('122500.10');
  });
});
