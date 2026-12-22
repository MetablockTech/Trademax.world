/**
 * Where an order goes, and why absent must keep meaning "the platform".
 *
 * The server routes on `destination`. With none, the order stays on the
 * platform engine even for a trader who HAS a usable broker connection —
 * marketClassifier.service.js says it in as many words:
 *
 *     // The default, and the whole point of the argument: no connection
 *     // lookup, no inference — an order the user didn't route to their
 *     // broker stays internal.
 *
 * That default is the safety property. Connecting a broker is not standing
 * consent to send every eligible order to a real, funded account at a real
 * exchange; it has to be chosen, per order. Before this argument existed the
 * path WAS inferred from "does the user have a connection", and Indian and
 * forex orders went to live brokerage accounts nobody had asked about.
 *
 * This app sent no `destination` at all until now, so every order it has
 * ever placed went to the platform. These tests make sure adding the field
 * did not quietly change that for any existing screen.
 */
import fs from 'fs';
import path from 'path';

import { ORDER_DESTINATION, ORDER_MODE, ORDER_SIDE } from '@/constants/trading';
import { serialiseOrder } from '@/api/trading.api';
import type { PlaceOrderRequest } from '@/types/trading';

const BACKEND = path.join(__dirname, '../../../backend/src');
const readBackend = (p: string): string => fs.readFileSync(path.join(BACKEND, p), 'utf8');

const base = (over: Partial<PlaceOrderRequest> = {}): PlaceOrderRequest => ({
  accountId: 'acc1',
  symbol: 'btcusd',
  side: ORDER_SIDE.BUY,
  orderMode: ORDER_MODE.MARKET,
  quantity: '0.01',
  idempotencyKey: 'k1',
  ...over,
});

describe('the default destination', () => {
  it('sends no destination when none was chosen', () => {
    const body = serialiseOrder(base());
    expect('destination' in body).toBe(false);
    expect('broker' in body).toBe(false);
  });

  it('sends no destination when PLATFORM was chosen explicitly', () => {
    // Saying nothing and saying PLATFORM mean the same thing to the server.
    // Only BROKER changes the route, so only BROKER is transmitted — a
    // screen that forgot to set the field cannot send `undefined` and have
    // it read as a deliberate choice.
    const body = serialiseOrder(base({ destination: ORDER_DESTINATION.PLATFORM }));
    expect('destination' in body).toBe(false);
  });

  it('every other field is unchanged by the addition', () => {
    // The guard that matters: adding a routing field must not alter what a
    // screen that never sets it already sends.
    expect(serialiseOrder(base())).toEqual({
      accountId: 'acc1',
      symbol: 'BTCUSD',
      side: 'BUY',
      orderMode: 'MARKET',
      quantity: '0.01',
      idempotencyKey: 'k1',
    });
  });
});

describe('routing to the broker', () => {
  it('sends the destination when the broker was chosen', () => {
    const body = serialiseOrder(base({ destination: ORDER_DESTINATION.BROKER }));
    expect(body.destination).toBe('BROKER');
  });

  it('names the broker when one was picked', () => {
    const body = serialiseOrder(
      base({ destination: ORDER_DESTINATION.BROKER, broker: 'BINANCE' }),
    );
    expect(body.broker).toBe('BINANCE');
  });

  it('omits the broker so the server can use the default connection', () => {
    const body = serialiseOrder(base({ destination: ORDER_DESTINATION.BROKER }));
    expect('broker' in body).toBe(false);
  });

  it('never names a broker without also asking for the broker route', () => {
    // A stray `broker` beside a platform order would be a claim the server
    // ignores — and a reader of the payload would reasonably believe it
    // went to the broker.
    const body = serialiseOrder(base({ broker: 'DHAN' }));
    expect('broker' in body).toBe(false);
    expect('destination' in body).toBe(false);
  });

  it('keeps the quantity a string on the broker route too', () => {
    // A Number() anywhere on this path turns 122500.10 into
    // 122500.09999999999 and quietly reprices the order.
    const body = serialiseOrder(
      base({ destination: ORDER_DESTINATION.BROKER, quantity: '122500.10' }),
    );
    expect(body.quantity).toBe('122500.10');
  });
});

describe('the contract with the server', () => {
  const classifier = readBackend('services/marketClassifier.service.js');

  it('the server still treats anything but BROKER as internal', () => {
    expect(classifier).toContain(
      "if (String(destination || '').trim().toUpperCase() !== DESTINATION.BROKER) {",
    );
  });

  it('and still says why that default exists', () => {
    // If this comment goes, someone has probably changed the rule.
    expect(classifier).toMatch(/an order the user didn't route to their broker/);
  });

  it('the destination values match the server enum', () => {
    expect(classifier).toContain(
      "const DESTINATION = { PLATFORM: 'PLATFORM', BROKER: 'BROKER' };",
    );
    expect(ORDER_DESTINATION.PLATFORM).toBe('PLATFORM');
    expect(ORDER_DESTINATION.BROKER).toBe('BROKER');
  });

  it('a requested broker route is REFUSED, never downgraded', () => {
    // The mirror of the safe default: a trader who picked their broker and
    // silently got a platform position is the same bug in reverse.
    const controller = readBackend('controllers/orderController.js');
    expect(controller).toContain("throw new AppError(msg, 400, 'DESTINATION_UNAVAILABLE');");
  });

  it('the broker route is gated on broker access', () => {
    const controller = readBackend('controllers/orderController.js');
    expect(controller).toContain("throw new AppError(BROKER_ACCESS_DENIED_MSG, 403, 'BROKER_ACCESS_DENIED');");
  });

  it('crypto is broker-eligible, so a connected exchange can take an order', () => {
    expect(classifier).toContain(
      'const BROKER_ELIGIBLE_MARKETS = new Set([MARKET.INDIAN, MARKET.FOREX, MARKET.CRYPTO]);',
    );
  });
});
