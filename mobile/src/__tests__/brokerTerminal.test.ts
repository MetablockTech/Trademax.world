import fs from 'fs';
import path from 'path';

import {
  adaptBrokerEvent,
  adaptBrokerOrder,
  adaptBrokerPortfolio,
  serialisePlaceBrokerOrder,
} from '@/api/broker.api';
import type { BrokerFunds, BrokerOrder, BrokerPosition } from '@/types/broker';
import {
  ackMessage,
  buildPlaceBrokerOrder,
  canCancel,
  emptyOrderPad,
  headlinePnl,
  isWrongMarket,
  linkOpenPositions,
  marketOf,
  newClientOrderId,
  orderEventToast,
  orderRowKey,
  orderTypesFor,
  padFundsAdvice,
  statusLabel,
  validateOrderPad,
  type OrderPadForm,
} from '@/utils/brokerTerminal';

/**
 * The Broker Terminal's Trade and Portfolio tabs — their decisions, and the
 * order body the server's strict schema accepts.
 *
 * The schema and the id pattern are READ from backend/src, so a change on the
 * server fails here instead of as a 400 on a phone.
 */

const ROOT = path.join(__dirname, '../../..');
const SCHEMAS = fs.readFileSync(path.join(ROOT, 'backend/src/brokers/validation/schemas.js'), 'utf8').replace(/\r\n/g, '\n');

/** The keys of one `const name = z.object({ … })` in schemas.js. */
const schemaKeys = (name: string): string[] => {
  const start = SCHEMAS.indexOf(`const ${name} = z.object({`);
  if (start < 0) throw new Error(`schema ${name} moved`);
  const end = SCHEMAS.indexOf('})', start);
  const block = SCHEMAS.slice(start, end);
  return [...block.matchAll(/^\s{2}(\w+)\s*[:,]/gm)].map((m) => m[1] as string);
};

const pad = (over: Partial<OrderPadForm> = {}): OrderPadForm => ({ ...emptyOrderPad(), ...over });

describe('the place body against schemas.placeOrder (.strict())', () => {
  const allowed = schemaKeys('placeOrder');

  it('is strict on the server, and every key sent is one it accepts', () => {
    expect(SCHEMAS).toMatch(/tag: z\.string\(\)\.trim\(\)\.max\(64\)\.optional\(\),\n\}\)\.strict\(\);/);
    const indian = serialisePlaceBrokerOrder(
      buildPlaceBrokerOrder(pad({ symbol: ' reliance ', qty: '10', orderType: 'SL', price: '2500.50', triggerPrice: '2499' }), 'BUY', {
        broker: 'DHAN', market: 'INDIAN', clientOrderId: 'PX-20260930-0A1B2C3D',
      }),
    );
    for (const k of Object.keys(indian)) expect(allowed).toContain(k);
    expect(indian).toEqual({
      broker: 'DHAN', clientOrderId: 'PX-20260930-0A1B2C3D', symbol: 'RELIANCE', side: 'BUY', qty: '10',
      orderType: 'SL', exchange: 'NSE', productType: 'INTRADAY', validity: 'DAY', price: '2500.50', triggerPrice: '2499',
    });
  });

  it('an MT / crypto order carries no exchange, product or validity; price only when the type uses it', () => {
    const fx = serialisePlaceBrokerOrder(
      buildPlaceBrokerOrder(pad({ symbol: 'EURUSD', qty: '0.10', orderType: 'MARKET', price: '1.1' }), 'SELL', {
        broker: 'MT5', market: 'FOREX', clientOrderId: 'PX-20260930-00000000',
      }),
    );
    expect(fx).toEqual({ broker: 'MT5', clientOrderId: 'PX-20260930-00000000', symbol: 'EURUSD', side: 'SELL', qty: '0.10', orderType: 'MARKET' });
  });

  it('qty and prices leave exactly as typed — the schema coerces, nothing here re-rounds', () => {
    expect(SCHEMAS).toMatch(/const qty = z\.coerce\.number\(\)/);
    expect(SCHEMAS).toMatch(/const price = z\.coerce\.number\(\)/);
    const body = serialisePlaceBrokerOrder(
      buildPlaceBrokerOrder(pad({ symbol: 'BTCUSDT', qty: '0.00012300', orderType: 'LIMIT', price: '67420.10' }), 'BUY', {
        broker: 'BINANCE', market: 'CRYPTO', clientOrderId: 'PX-20260930-FFFFFFFF',
      }),
    );
    expect(body.qty).toBe('0.00012300');
    expect(body.price).toBe('67420.10');
  });
});

describe('the idempotency key', () => {
  it('matches the server\'s own pattern, dated by the IST trading day', () => {
    const pattern = /clientOrderId = z\.string\(\)\.trim\(\)\.regex\((\/.*\/i?),/.exec(SCHEMAS)?.[1];
    expect(pattern).toBeDefined();
    const [, source, flags] = /^\/(.*)\/(\w*)$/.exec(pattern as string) as RegExpExecArray;
    const serverRegex = new RegExp(source as string, flags);
    // 20:00 UTC on the 30th is 01:30 IST on the 1st — the broker's order-book day.
    const id = newClientOrderId(new Date('2026-09-30T20:00:00Z'), () => 0.5);
    expect(id).toBe('PX-20261001-88888888');
    expect(serverRegex.test(id)).toBe(true);
    expect(serverRegex.test(newClientOrderId())).toBe(true);
  });
});

describe('the pad\'s checks (BrokerOrderPad.jsx, in its order and words)', () => {
  const ctx = { market: 'INDIAN' as const, wrongMarket: false, broker: 'DHAN' };
  it.each([
    [pad(), ctx, 'Enter a symbol'],
    [pad({ symbol: 'EURUSD' }), { ...ctx, wrongMarket: true }, 'DHAN cannot trade EURUSD — place it on your platform account.'],
    [pad({ symbol: 'SBIN', qty: '0' }), ctx, 'Enter a valid quantity'],
    [pad({ symbol: 'SBIN', qty: '1.5' }), ctx, 'Quantity must be a whole number'],
    [pad({ symbol: 'SBIN', qty: '5', orderType: 'LIMIT' }), ctx, 'This order type needs a price'],
    [pad({ symbol: 'SBIN', qty: '5', orderType: 'SL_M' }), ctx, 'This order type needs a trigger price'],
    [pad({ symbol: 'EURUSD', qty: 'abc' }), { ...ctx, market: 'FOREX' as const }, 'Enter a valid lots'],
    [pad({ symbol: 'EURUSD', qty: '0.01' }), { ...ctx, market: 'FOREX' as const }, null],
  ])('%#', (form, c, want) => {
    expect(validateOrderPad(form, c)).toBe(want);
  });

  it('MT4 / MT5 offers market and limit only; no catalogue yet reads as Indian', () => {
    expect(orderTypesFor('FOREX').map((o) => o.value)).toEqual(['MARKET', 'LIMIT']);
    expect(orderTypesFor('INDIAN').map((o) => o.value)).toEqual(['MARKET', 'LIMIT', 'SL', 'SL_M']);
    expect(marketOf(null)).toBe('INDIAN');
    expect(marketOf(['forex'])).toBe('FOREX');
    expect(marketOf(['CRYPTO', 'INDIAN'])).toBe('INDIAN');
  });

  it('a symbol is refused only when both markets are known and differ', () => {
    expect(isWrongMarket(['INDIAN'], 'FOREX')).toBe(true);
    expect(isWrongMarket(['INDIAN'], 'INDIAN')).toBe(false);
    expect(isWrongMarket(['INDIAN'], null)).toBe(false);
    expect(isWrongMarket(null, 'FOREX')).toBe(false);
  });
});

describe('money advice before sending (advisory — the broker decides)', () => {
  const funds = (over: Partial<BrokerFunds> = {}): BrokerFunds => ({
    broker: 'DHAN', availableCash: '1000', utilizedMargin: '0', totalBalance: '1000', openingBalance: '0', collateral: '0',
    withdrawableBalance: '0', realizedPnl: '0', unrealizedPnl: '0', exposureMargin: '0', spanMargin: '0', currency: 'INR', tradeAllowed: true, ...over,
  });
  it('no cash, short cash, broker-blocked; a SELL needs no cash; a MARKET order claims no cost', () => {
    expect(padFundsAdvice(pad({ qty: '1' }), 'BUY', funds({ availableCash: '0' })).noCash).toBe(true);
    expect(padFundsAdvice(pad({ qty: '10', orderType: 'LIMIT', price: '200' }), 'BUY', funds()).shortCash).toBe(true);
    expect(padFundsAdvice(pad({ qty: '10', orderType: 'LIMIT', price: '200' }), 'SELL', funds()).shortCash).toBe(false);
    expect(padFundsAdvice(pad({ qty: '10' }), 'BUY', funds()).estCost).toBeNull();
    expect(padFundsAdvice(pad(), 'BUY', funds({ tradeAllowed: false })).brokerBlocked).toBe(true);
    expect(padFundsAdvice(pad({ qty: '1' }), 'BUY', null)).toMatchObject({ cash: null, noCash: false });
  });
});

describe('the order book', () => {
  const order = (over: Partial<BrokerOrder>): BrokerOrder => ({
    ...adaptBrokerOrder({ symbol: 'EURUSD', side: 'BUY', qty: 0.01, status: 'FILLED', broker: 'MT5' }),
    ...over,
  });
  const position = (over: Partial<BrokerPosition>): BrokerPosition => ({
    symbol: 'EURUSD', exchange: null, side: 'BUY', qty: '0.01', averagePrice: '1.08', lastPrice: '1.09', pnl: '1', product: null, securityId: null, ...over,
  });

  it('adapts our records: numbers become strings, pending is derived, unknown statuses pass through', () => {
    const o = adaptBrokerOrder({ orderId: 12345, clientOrderId: 'PX-20260930-00000001', symbol: 'sbin', qty: 10, filledQty: 4, price: 800.5, status: 'broker_accepted' });
    expect(o).toMatchObject({ orderId: '12345', symbol: 'SBIN', qty: '10', filledQty: '4', pendingQty: '6', price: '800.5', status: 'BROKER_ACCEPTED' });
    expect(statusLabel('BROKER_ACCEPTED')).toBe('Sent to broker');
    expect(statusLabel('SOMETHING_NEW')).toBe('SOMETHING NEW');
  });

  it('cancel needs OUR id and a working order', () => {
    expect(canCancel({ status: 'EXCHANGE_ACCEPTED', clientOrderId: 'PX-20260930-00000001' })).toBe(true);
    expect(canCancel({ status: 'EXCHANGE_ACCEPTED', clientOrderId: null })).toBe(false);
    expect(canCancel({ status: 'FILLED', clientOrderId: 'PX-20260930-00000001' })).toBe(false);
  });

  it('links filled orders to open positions — by id first, then by symbol', () => {
    // Hedged: two BUY 0.01 EURUSD orders, two positions — one linked by id, one by symbol.
    const orders = [
      order({ orderId: '9001', clientOrderId: 'PX-20260930-00000002' }),
      order({ orderId: '9000', clientOrderId: 'PX-20260930-00000001' }),
      order({ orderId: '8000', clientOrderId: 'PX-20260930-00000003', symbol: 'GBPUSD' }),
      order({ orderId: '7000', clientOrderId: 'PX-20260930-00000004', status: 'CANCELLED' }),
    ];
    const positions = [position({ securityId: '9000' }), position({ securityId: '5555' })];
    const mine = linkOpenPositions(orders, positions);
    expect(mine.get('PX-20260930-00000001')?.securityId).toBe('9000');
    expect(mine.get('PX-20260930-00000002')?.securityId).toBe('5555');
    expect(mine.has('PX-20260930-00000003')).toBe(false);
    expect(mine.has('PX-20260930-00000004')).toBe(false);
    expect(mine.size).toBe(2);
    // Keyed by the row key: our id when the order has one, else broker:orderId.
    expect(orderRowKey({ clientOrderId: 'PX-20260930-00000001', orderId: '9000', broker: 'MT5' })).toBe('PX-20260930-00000001');
    expect(orderRowKey({ clientOrderId: null, orderId: '9000', broker: 'MT5' })).toBe('MT5:9000');
  });
});

describe('the portfolio and live events', () => {
  it('a degraded summary keeps what arrived and names what did not; absent funds are unknown, not zero', () => {
    const p = adaptBrokerPortfolio({
      broker: 'dhan', positions: [{ symbol: 'SBIN', qty: 5, pnl: 12.5 }], holdings: [],
      totals: { totalPnl: 100 }, errors: [{ code: 'FUNDS_FAILED', message: 'Funds unavailable' }],
    });
    expect(p.broker).toBe('DHAN');
    expect(p.funds).toBeNull();
    expect(p.positions[0]).toMatchObject({ symbol: 'SBIN', qty: '5', pnl: '12.5' });
    expect(p.errors).toEqual([{ code: 'FUNDS_FAILED', message: 'Funds unavailable' }]);
  });

  it('the headline P&L swaps the positions\' share for the fresh one', () => {
    // Summary said 100 total, of which positions were 40; positions now say 55.
    expect(headlinePnl('100', 40, [{ pnl: '30' }, { pnl: '25' }])).toBe(115);
  });

  it('user:broker frames: order, positions, funds, stream — anything else is ignored', () => {
    expect(adaptBrokerEvent({ type: 'order', order: { symbol: 'SBIN', status: 'FILLED', side: 'BUY', qty: 5, filledQty: 5 } }))
      .toMatchObject({ type: 'order', order: { symbol: 'SBIN', status: 'FILLED' } });
    expect(adaptBrokerEvent({ type: 'positions', broker: 'mt5', positions: [{ symbol: 'EURUSD', qty: 0.01 }] }))
      .toMatchObject({ type: 'positions', broker: 'MT5', positions: [{ symbol: 'EURUSD', qty: '0.01' }] });
    expect(adaptBrokerEvent({ type: 'funds', broker: 'MT5', funds: { availableCash: 50, currency: 'usd' } }))
      .toMatchObject({ type: 'funds', funds: { availableCash: '50', currency: 'USD' } });
    expect(adaptBrokerEvent({ type: 'stream', broker: 'DHAN', state: 'failed' })).toMatchObject({ type: 'stream', state: 'FAILED' });
    expect(adaptBrokerEvent({ type: 'quote' })).toBeNull();
    expect(adaptBrokerEvent('nope')).toBeNull();
  });

  it('only fills and rejections speak; "accepted" never reads as done', () => {
    const filled = adaptBrokerOrder({ symbol: 'SBIN', side: 'BUY', qty: 5, filledQty: 5, status: 'FILLED' });
    expect(orderEventToast(filled)).toEqual({ tone: 'accent', title: 'Filled: BUY 5 SBIN' });
    const rejected = adaptBrokerOrder({ symbol: 'SBIN', side: 'BUY', qty: 5, status: 'REJECTED', statusMessage: 'RMS: margin' });
    expect(orderEventToast(rejected)).toEqual({ tone: 'down', title: 'Rejected: SBIN — RMS: margin' });
    expect(orderEventToast(adaptBrokerOrder({ status: 'BROKER_ACCEPTED' }))).toBeNull();
    const ack = { broker: 'DHAN', orderId: '1', clientOrderId: 'x', status: 'BROKER_ACCEPTED', message: null, duplicate: false };
    expect(ackMessage(ack, { side: 'BUY', qty: '5', symbol: 'SBIN' }, 'DHAN'))
      .toBe('BUY 5 SBIN — sent to DHAN. Watch the Status column for the result.');
  });
});
