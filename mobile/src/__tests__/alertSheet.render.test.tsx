import React, { act } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('@/api/client', () => ({
  get: jest.fn(), post: jest.fn(), put: jest.fn(), patch: jest.fn(), del: jest.fn(), setSessionExpiredHandler: jest.fn(),
}));

/* eslint-disable import/first */
import { post, put } from '@/api/client';
import { AlertSheet } from '@/components/alerts/AlertSheet';
import { useAlertsStore } from '@/store/alertsStore';
import type { PriceAlert } from '@/types/alerts';
/* eslint-enable import/first */

/**
 * The app's create / edit alert sheet: opened from the chart at a price, it
 * sends the TradingView-style body the server takes; opened on an alert, it
 * edits that alert in place.
 */

interface Node { type: unknown; props: Record<string, unknown>; findAll(p: (n: Node) => boolean): Node[] }
interface Renderer { root: Node; unmount(): void }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { create } = require('react-test-renderer') as { create: (el: React.ReactElement) => Renderer };

const METRICS = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } };
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};
let mounted: Renderer | null = null;
const mount = async (el: React.ReactElement): Promise<Renderer> => {
  await act(async () => { mounted = create(<SafeAreaProvider initialMetrics={METRICS}>{el}</SafeAreaProvider>); });
  await settle();
  return mounted as unknown as Renderer;
};
afterEach(async () => {
  const r = mounted;
  mounted = null;
  if (r) await act(async () => { r.unmount(); });
  useAlertsStore.getState().reset();
});

const mockPost = post as jest.Mock;
const mockPut = put as jest.Mock;
beforeEach(() => { mockPost.mockReset(); mockPut.mockReset(); });

/** A Button / Chip by its label. */
const byLabel = (r: Renderer, label: string): Node | undefined =>
  r.root.findAll((n) => typeof n.type !== 'string' && n.props.label === label && typeof n.props.onPress === 'function')[0];
const press = async (n: Node | undefined): Promise<void> => {
  expect(n).toBeDefined();
  await act(async () => { (n!.props.onPress as () => void)(); });
  await settle();
};

describe('the alert sheet', () => {
  it('from the chart: a price alert at the chart price, on the chart interval', async () => {
    mockPost.mockResolvedValue({ _id: 'n1', symbol: 'BTCUSD', isActive: true });
    const onSaved = jest.fn();
    const onClose = jest.fn();
    const r = await mount(
      <AlertSheet visible onClose={onClose} symbol="btcusd" price={81930.456} interval="1d" precision={2} onSaved={onSaved} />,
    );
    await press(byLabel(r, 'Once per bar close'));
    await press(byLabel(r, 'Create'));
    expect(mockPost).toHaveBeenCalledTimes(1);
    const body = mockPost.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(body).toMatchObject({
      symbol: 'BTCUSD',
      interval: '1d',
      trigger: 'ONCE_PER_BAR_CLOSE',
      message: '',
      channels: { app: true, toast: true, email: false },
      conditions: [{ left: { id: 'PRICE' }, operator: 'CROSSING', rightKind: 'VALUE', value: '81930.46' }],
    });
    // A month out by default.
    expect(Math.abs(new Date(String(body.expiresAt)).getTime() - Date.now() - 30 * 86400000)).toBeLessThan(120000);
    expect(onSaved).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('an indicator condition is added with its defaults; open-ended sends null', async () => {
    mockPost.mockResolvedValue({ _id: 'n2', symbol: 'XAUUSD', isActive: true });
    const r = await mount(<AlertSheet visible onClose={() => {}} symbol="XAUUSD" price={2412.5} interval="1h" precision={2} />);
    await press(byLabel(r, '+ Add condition'));
    await press(byLabel(r, 'Open-ended'));
    await press(byLabel(r, 'Create'));
    const body = mockPost.mock.calls[0]?.[1] as { conditions: Record<string, unknown>[]; expiresAt: unknown };
    expect(body.conditions).toHaveLength(2);
    expect(body.conditions[1]).toEqual({ left: { id: 'RSI', period: '14' }, operator: 'GREATER_THAN', rightKind: 'VALUE', value: '70' });
    expect(body.expiresAt).toBeNull();
  });

  it('nothing is sent without a value; the reason is shown', async () => {
    const r = await mount(<AlertSheet visible onClose={() => {}} symbol="XAUUSD" price={null} precision={2} />);
    await press(byLabel(r, 'Create'));
    expect(mockPost).not.toHaveBeenCalled();
    const banner = r.root.findAll((n) => n.props.message === 'Condition 1: enter the value to compare with.');
    expect(banner.length).toBeGreaterThan(0);
  });

  it('editing keeps the alert\'s own expiry and PUTs it', async () => {
    const until = new Date(Date.now() + 5 * 86400000).toISOString();
    const alert = {
      id: 'a7', symbol: 'EURUSD', direction: null, targetPrice: null, note: null, repeatable: true, isActive: true,
      triggeredAt: null, triggeredPrice: null, triggerCount: 0, createdAt: '2026-10-01T00:00:00Z',
      conditions: [{ left: { id: 'EMA', period: 9 }, operator: 'CROSSING_UP', rightKind: 'SERIES', right: { id: 'EMA', period: 21 } }],
      interval: '4h', trigger: 'ONCE_PER_BAR', expiresAt: until, message: 'trend turn',
      channels: { app: true, toast: false, email: false }, summary: 'EMA(9) Crossing Up EMA(21)', status: 'ACTIVE',
    } as PriceAlert;
    mockPut.mockResolvedValue({ _id: 'a7', symbol: 'EURUSD', isActive: true });
    const r = await mount(<AlertSheet visible onClose={() => {}} alert={alert} />);
    await press(byLabel(r, 'Save'));
    expect(mockPut.mock.calls[0]?.[0]).toBe('/api/reports/alerts/a7');
    expect(mockPut.mock.calls[0]?.[1]).toMatchObject({
      symbol: 'EURUSD',
      interval: '4h',
      trigger: 'ONCE_PER_BAR',
      expiresAt: until,
      message: 'trend turn',
      channels: { app: true, toast: false, email: false },
      conditions: [{ left: { id: 'EMA', period: '9' }, operator: 'CROSSING_UP', rightKind: 'SERIES', right: { id: 'EMA', period: '21' } }],
    });
  });
});
