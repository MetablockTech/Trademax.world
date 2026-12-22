import React, { act } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('@/api/broker.api', () => {
  const actual = jest.requireActual('@/api/broker.api');
  return {
    ...actual,
    brokerApi: {
      funds: jest.fn(),
      placeOrder: jest.fn(),
      orders: jest.fn(),
      positions: jest.fn(),
      cancelOrder: jest.fn(),
      closePosition: jest.fn(),
    },
  };
});
jest.mock('@/api/instruments.api', () => ({ instrumentsApi: { search: jest.fn(async () => []) } }));

/* eslint-disable import/first */
import { adaptBrokerFunds, adaptBrokerOrder, brokerApi } from '@/api/broker.api';
import { BrokerOrderBook } from '@/components/brokers/BrokerOrderBook';
import { BrokerOrderPad } from '@/components/brokers/BrokerOrderPad';
import { MT_PALETTE } from '@/components/brokers/mtInk';
import { useToastStore } from '@/store/toastStore';
import type { BrokerPosition } from '@/types/broker';
/* eslint-enable import/first */

/**
 * The Broker Terminal's Trade tab, mounted: what pressing the button actually
 * sends, and what the order book offers on each row. The logic under it is
 * pinned in brokerTerminal.test.ts; this proves the screen is wired to it.
 */

interface Node { type: unknown; props: Record<string, unknown>; parent: Node | null; findAll(p: (n: Node) => boolean): Node[] }
interface Renderer { root: Node; toJSON(): unknown; unmount(): void }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { create } = require('react-test-renderer') as { create: (el: React.ReactElement) => Renderer };

const api = brokerApi as unknown as Record<string, jest.Mock>;
const ink = MT_PALETTE.dark;
const ID = /^PX-\d{8}-[0-9A-F]{8}$/;

const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};
const METRICS = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } };
/** Inside a SafeAreaProvider, as the app's root is — the confirm sheet reads the insets. */
const mount = async (el: React.ReactElement): Promise<Renderer> => {
  let r: Renderer | null = null;
  await act(async () => { r = create(<SafeAreaProvider initialMetrics={METRICS}>{el}</SafeAreaProvider>); });
  await settle();
  return r as unknown as Renderer;
};
const textOf = (node: unknown): string => {
  if (node == null) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf((node as { children?: unknown }).children ?? null);
};
const input = (r: Renderer, placeholder: string): Node => {
  const n = r.root.findAll((x) => x.type === 'TextInput' && x.props.placeholder === placeholder)[0];
  if (!n) throw new Error(`no input "${placeholder}"`);
  return n;
};
const type = async (r: Renderer, placeholder: string, value: string): Promise<void> => {
  await act(async () => { (input(r, placeholder).props.onChangeText as (v: string) => void)(value); });
  await settle();
};
const press = async (node: Node | undefined): Promise<void> => {
  let n: Node | null | undefined = node;
  while (n && typeof n.props.onPress !== 'function') n = n.parent;
  if (!n) throw new Error('nothing pressable');
  await act(async () => { (n?.props.onPress as () => void)(); });
  await settle();
};
const byText = (r: Renderer, text: string): Node | undefined =>
  r.root.findAll((x) => typeof x.type === 'string' && x.props.children === text)[0];
const submitButton = (r: Renderer): Node | undefined =>
  r.root.findAll((x) => typeof x.type === 'string' && x.props.testID === 'broker-order-submit')[0];

const funds = adaptBrokerFunds('DHAN', { availableCash: 50_000, currency: 'INR' });
const ack = { broker: 'DHAN', orderId: '1001', clientOrderId: null, status: 'BROKER_ACCEPTED', message: null, duplicate: false };

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.funds?.mockResolvedValue(funds);
  useToastStore.setState({ spec: null } as never);
});

describe('the order pad', () => {
  it('an Indian order: the exact body the strict schema accepts, and a "sent" (not "done") toast', async () => {
    api.placeOrder?.mockResolvedValue(ack);
    const onPlaced = jest.fn();
    const r = await mount(<BrokerOrderPad ink={ink} broker="DHAN" markets={['INDIAN']} onPlaced={onPlaced} />);
    await type(r, 'RELIANCE', 'sbin');
    await type(r, '0', '10');
    await press(submitButton(r));

    expect(api.placeOrder).toHaveBeenCalledTimes(1);
    const req = api.placeOrder?.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(req).toEqual({
      broker: 'DHAN', clientOrderId: expect.stringMatching(ID), symbol: 'SBIN', side: 'BUY', qty: '10',
      orderType: 'MARKET', exchange: 'NSE', productType: 'INTRADAY', validity: 'DAY',
    });
    expect(useToastStore.getState().spec?.title).toBe('BUY 10 SBIN — sent to DHAN. Watch the Status column for the result.');
    expect(onPlaced).toHaveBeenCalledTimes(1);
    r.unmount();
  });

  it('refuses in the web\'s words before anything is sent', async () => {
    const r = await mount(<BrokerOrderPad ink={ink} broker="DHAN" markets={['INDIAN']} onPlaced={jest.fn()} />);
    await press(submitButton(r));
    expect(api.placeOrder).not.toHaveBeenCalled();
    expect(useToastStore.getState().spec).toMatchObject({ tone: 'down', title: 'Enter a symbol' });
    await type(r, 'RELIANCE', 'SBIN');
    await type(r, '0', '2.5');
    await press(submitButton(r));
    expect(useToastStore.getState().spec?.title).toBe('Quantity must be a whole number');
    expect(api.placeOrder).not.toHaveBeenCalled();
    r.unmount();
  });

  it('a dropped response is retried as the SAME order; a refusal makes the next press a new one', async () => {
    const r = await mount(<BrokerOrderPad ink={ink} broker="DHAN" markets={['INDIAN']} onPlaced={jest.fn()} />);
    await type(r, 'RELIANCE', 'SBIN');
    await type(r, '0', '5');
    api.placeOrder?.mockRejectedValueOnce({ kind: 'network', message: 'No connection', retryable: true });
    await press(submitButton(r));
    api.placeOrder?.mockRejectedValueOnce({ kind: 'http', message: 'Market closed', status: 422, retryable: false });
    await press(submitButton(r));
    api.placeOrder?.mockResolvedValueOnce(ack);
    await press(submitButton(r));
    const ids = (api.placeOrder?.mock.calls ?? []).map((c) => (c[0] as { clientOrderId: string }).clientOrderId);
    expect(ids).toHaveLength(3);
    expect(ids[1]).toBe(ids[0]); // no answer → same key
    expect(ids[2]).not.toBe(ids[1]); // refused → a new attempt
    r.unmount();
  });

  it('an MT broker: lots, market / limit only, no exchange, product or validity', async () => {
    api.placeOrder?.mockResolvedValue({ ...ack, broker: 'MT5' });
    const r = await mount(<BrokerOrderPad ink={ink} broker="MT5" markets={['FOREX']} onPlaced={jest.fn()} />);
    const text = textOf(r.toJSON());
    expect(text).toContain('Lots');
    expect(text).not.toContain('Exchange');
    expect(text).not.toContain('Stop-loss');
    await type(r, 'EURUSD', 'EURUSD');
    await type(r, '0.01', '0.10');
    await press(submitButton(r));
    expect(api.placeOrder?.mock.calls[0]?.[0]).toEqual({
      broker: 'MT5', clientOrderId: expect.stringMatching(ID), symbol: 'EURUSD', side: 'BUY', qty: '0.10', orderType: 'MARKET',
    });
    r.unmount();
  });
});

describe('the order book', () => {
  const working = adaptBrokerOrder({ clientOrderId: 'PX-20260930-0000000A', orderId: '8000', symbol: 'EURUSD', side: 'BUY', qty: 0.01, status: 'EXCHANGE_ACCEPTED', orderType: 'LIMIT', price: 1.05 });
  const filled = adaptBrokerOrder({ clientOrderId: 'PX-20260930-0000000B', orderId: '9000', symbol: 'GBPUSD', side: 'BUY', qty: 0.01, filledQty: 0.01, status: 'FILLED', orderType: 'MARKET' });
  const held: BrokerPosition = {
    symbol: 'GBPUSD', exchange: null, side: 'BUY', qty: '0.01', averagePrice: '1.27', lastPrice: '1.28', pnl: '1', product: null, securityId: '9000',
  };

  it('Cancel on a working order of ours; OPEN and Close on a filled order still holding its position', async () => {
    api.orders?.mockResolvedValue([working, filled]);
    api.positions?.mockResolvedValue([held]);
    api.cancelOrder?.mockResolvedValue({ ...ack, status: 'CANCELLED' });
    api.closePosition?.mockResolvedValue({ ...ack, status: 'FILLED' });
    const onChanged = jest.fn();
    const r = await mount(
      <BrokerOrderBook ink={ink} broker="MT5" markets={['FOREX']} refreshSignal={0} onChanged={onChanged} />,
    );
    const text = textOf(r.toJSON());
    expect(text).toContain('Working');
    expect(text).toContain('OPEN');
    expect(api.orders).toHaveBeenCalledWith('MT5', { force: false });

    await press(byText(r, 'Cancel'));
    expect(api.cancelOrder).toHaveBeenCalledWith('PX-20260930-0000000A');

    await press(byText(r, 'Close'));
    // Nothing closes on the first press — the sheet asks.
    expect(api.closePosition).not.toHaveBeenCalled();
    expect(textOf(r.toJSON())).toContain('Close your LONG 0.01 GBPUSD position at market?');
    await press(byText(r, 'Close at market'));
    expect(api.closePosition).toHaveBeenCalledWith('MT5', held);
    expect(onChanged).toHaveBeenCalledTimes(2);
    r.unmount();
  });

  it('an order opened in the broker\'s own terminal (no id of ours) offers no Cancel', async () => {
    api.orders?.mockResolvedValue([{ ...working, clientOrderId: null }]);
    api.positions?.mockResolvedValue([]);
    const r = await mount(<BrokerOrderBook ink={ink} broker="MT5" markets={['FOREX']} refreshSignal={0} onChanged={jest.fn()} />);
    expect(byText(r, 'Cancel')).toBeUndefined();
    r.unmount();
  });
});
