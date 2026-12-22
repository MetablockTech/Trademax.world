import { ORDER_MODE, ORDER_SIDE } from '@/constants/trading';
import type { Instrument } from '@/types/market';
import { buildQuickOrder } from '@/utils/quickOrder';

/**
 * One tap on BUY now places a real market order with no ticket and no
 * confirmation, so this builder is the last thing between a thumb and the
 * broker. Every test here is a way it could send something the trader did
 * not ask for.
 */
const instrument = {
  symbol: 'EURUSD',
  name: 'Euro / US Dollar',
  category: 'FOREX',
  pricePrecision: 5,
  quantityPrecision: 2,
  lotSize: '0.01',
  minOrderSize: '0.01',
  tradingEnabled: true,
} as unknown as Instrument;

const base = {
  accountId: 'acc_1',
  instrument,
  side: ORDER_SIDE.BUY,
  defaultVolume: '0.01',
  leverage: 100,
  idempotencyKey: 'ord_abc',
};

describe('buildQuickOrder', () => {
  it('is always a market order — a one-tap limit would need a price', () => {
    expect(buildQuickOrder(base).orderMode).toBe(ORDER_MODE.MARKET);
    expect(buildQuickOrder(base).price).toBeUndefined();
  });

  it('uses the default volume when the caller has none', () => {
    expect(buildQuickOrder(base).quantity).toBe('0.01');
  });

  it("uses the caller's volume when it has one", () => {
    const req = buildQuickOrder({ ...base, options: { quantity: '2.50' } });
    expect(req.quantity).toBe('2.50');
  });

  it('falls back to the default when the caller passes blank', () => {
    for (const quantity of ['', '   ']) {
      expect(buildQuickOrder({ ...base, options: { quantity } }).quantity).toBe('0.01');
    }
  });

  it('never reformats the size', () => {
    // '0.10' through a number and back is '0.1'. On a broker reading lots to
    // two places that is a tenth of the intended trade.
    const req = buildQuickOrder({ ...base, options: { quantity: '0.10' } });
    expect(req.quantity).toBe('0.10');

    const big = buildQuickOrder({ ...base, options: { quantity: '122500.10' } });
    expect(big.quantity).toBe('122500.10');
  });

  it('omits levels that were never set, rather than sending zero', () => {
    const req = buildQuickOrder({ ...base, options: { stopLoss: '', takeProfit: '  ' } });
    expect(req).not.toHaveProperty('stopLoss');
    expect(req).not.toHaveProperty('takeProfit');
  });

  it('carries levels that were set, untouched', () => {
    const req = buildQuickOrder({
      ...base,
      options: { stopLoss: '1.15000', takeProfit: '1.16000' },
    });
    expect(req.stopLoss).toBe('1.15000');
    expect(req.takeProfit).toBe('1.16000');
  });

  it('keeps the side it was given', () => {
    expect(buildQuickOrder({ ...base, side: ORDER_SIDE.SELL }).side).toBe(ORDER_SIDE.SELL);
  });

  it('carries the account, symbol, leverage and idempotency key through', () => {
    const req = buildQuickOrder(base);
    expect(req.accountId).toBe('acc_1');
    expect(req.symbol).toBe('EURUSD');
    expect(req.leverage).toBe(100);
    // Without this the double-tap guard on the server has nothing to match,
    // and an impatient second tap opens a second position.
    expect(req.idempotencyKey).toBe('ord_abc');
  });
});
