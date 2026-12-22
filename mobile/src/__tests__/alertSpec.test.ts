jest.mock('@/api/client', () => ({
  get: jest.fn(), post: jest.fn(), put: jest.fn(), patch: jest.fn(), del: jest.fn(), setSessionExpiredHandler: jest.fn(),
}));

/* eslint-disable import/first */
import { alertsApi } from '@/api/alerts.api';
import { post, put } from '@/api/client';
import * as app from '@/utils/alertSpec';
/* eslint-enable import/first */

/**
 * Alerts — the app speaks the server's vocabulary.
 *
 * utils/alertSpec.ts is a hand-kept TypeScript copy of the server's
 * backend/src/utils/alertSpec.js. If the two drift, the app offers a series
 * or operator the server refuses, or describes an alert in words the web
 * never shows. The server's module is loaded here and compared.
 */

// eslint-disable-next-line @typescript-eslint/no-require-imports
const server = require('../../../backend/src/utils/alertSpec.js') as Record<string, unknown> & {
  describeCondition: (c: unknown) => string;
  defaultMessage: (a: unknown) => string;
  fmtNum: (v: unknown) => string;
  normalizeCondition: (c: unknown, i: number) => unknown;
};

const mockPost = post as jest.Mock;
const mockPut = put as jest.Mock;

describe('the alert vocabulary', () => {
  it.each(['SERIES', 'OPERATORS', 'TRIGGERS', 'INTERVALS', 'INTERVAL_LABELS', 'LIMITS', 'DEFAULT_CHANNELS'])(
    '%s matches the server',
    (key) => {
      expect(JSON.parse(JSON.stringify((app as Record<string, unknown>)[key]))).toEqual(JSON.parse(JSON.stringify(server[key])));
    },
  );

  const samples: unknown[] = [
    { left: { id: 'PRICE' }, operator: 'CROSSING', rightKind: 'VALUE', value: 81930 },
    { left: { id: 'RSI' }, operator: 'CROSSING_UP', value: 30 },
    { left: { id: 'EMA', period: 9 }, operator: 'CROSSING', rightKind: 'SERIES', right: { id: 'EMA', period: 21 } },
    { left: { id: 'BB', output: 'lower' }, operator: 'GREATER_THAN', rightKind: 'SERIES', right: { id: 'PRICE' } },
    { left: { id: 'MACD', output: 'histogram' }, operator: 'CROSSING_DOWN', value: -0.5 },
    { left: { id: 'STOCH' }, operator: 'LESS_THAN', value: 20 },
    { operator: 'ENTERING_CHANNEL', upper: 82000, lower: 80000 },
    { operator: 'MOVING_UP_PCT', value: 2, bars: 5 },
    { left: { id: 'VOLUME' }, operator: 'MOVING_DOWN', value: 150, bars: 1 },
  ];

  it.each(samples.map((s, i) => [i, s]))('condition %i reads the same as on the server', (_i, raw) => {
    const c = server.normalizeCondition(raw, 0) as app.AlertCondition;
    expect(app.describeCondition(c)).toBe(server.describeCondition(c));
  });

  it('the default message is the server\'s', () => {
    const one = [server.normalizeCondition(samples[0], 0)] as app.AlertCondition[];
    const vol = [server.normalizeCondition({ left: { id: 'VOLUME' }, operator: 'CROSSING', value: 405 }, 0)] as app.AlertCondition[];
    expect(app.defaultMessage({ symbol: 'BTCUSD', conditions: one, interval: '1m' })).toBe('BTCUSD Crossing 81,930');
    expect(app.defaultMessage({ symbol: 'BTCUSD', conditions: vol, interval: '1d' })).toBe('Volume Crossing 405 on BTCUSD, 1D');
    expect(app.defaultMessage({ symbol: 'BTCUSD', conditions: vol, interval: '1d' }))
      .toBe(server.defaultMessage({ symbol: 'BTCUSD', conditions: vol, interval: '1d' }));
  });

  it('numbers are written the same way', () => {
    for (const v of [81930, 1234567.125, -0.5, 0.00001234, 'x']) expect(app.fmtNum(v)).toBe(server.fmtNum(v));
  });
});

describe('the alerts API', () => {
  beforeEach(() => { mockPost.mockReset(); mockPut.mockReset(); });

  const row = {
    _id: 'a1',
    symbol: 'xauusd',
    conditions: [{ left: { id: 'RSI', period: 14 }, operator: 'GREATER_THAN', rightKind: 'VALUE', value: 70 }],
    interval: '1h',
    trigger: 'ONCE_PER_BAR_CLOSE',
    expiresAt: null,
    message: null,
    channels: { app: true, toast: false, email: true },
    summary: 'RSI(14) Greater Than 70',
    status: 'ACTIVE',
    isActive: true,
    triggerCount: 2,
    direction: null,
    targetPrice: null,
    createdAt: '2026-10-16T10:00:00.000Z',
  };

  it('creates a rule with the whole spec and reads the reply', async () => {
    mockPost.mockResolvedValue(row);
    const req = {
      symbol: 'xauusd',
      conditions: [{ left: { id: 'RSI', period: '14' }, operator: 'GREATER_THAN', rightKind: 'VALUE', value: '70' }],
      interval: '1h' as const,
      trigger: 'ONCE_PER_BAR_CLOSE' as const,
      expiresAt: null,
      message: '',
      channels: { app: true, toast: false, email: true },
    };
    const saved = await alertsApi.createRule(req);
    expect(mockPost).toHaveBeenCalledWith('/api/reports/alerts', { ...req, symbol: 'XAUUSD' }, {}, 'alerts.createRule');
    expect(saved).toMatchObject({
      id: 'a1', symbol: 'XAUUSD', interval: '1h', trigger: 'ONCE_PER_BAR_CLOSE', expiresAt: null,
      summary: 'RSI(14) Greater Than 70', status: 'ACTIVE', triggerCount: 2, direction: null, targetPrice: null,
      channels: { app: true, toast: false, email: true },
    });
  });

  it('updates by id', async () => {
    mockPut.mockResolvedValue({ ...row, interval: '4h' });
    const saved = await alertsApi.update('a1', {
      symbol: 'XAUUSD', conditions: [], interval: '4h', trigger: 'ONCE', channels: { app: true, toast: true, email: false },
    });
    expect(mockPut.mock.calls[0]?.[0]).toBe('/api/reports/alerts/a1');
    expect(saved.interval).toBe('4h');
  });

  it('pause / resume sends the state wanted, and reads back the alert', async () => {
    mockPut.mockResolvedValue({ ...row, isActive: false, status: 'TRIGGERED', triggeredAt: '2026-10-17T04:00:00Z' });
    const saved = await alertsApi.toggle('a1', false);
    expect(mockPut).toHaveBeenCalledWith('/api/reports/alerts/a1/toggle', { active: false }, {}, 'alerts.toggle');
    expect(saved).toMatchObject({ id: 'a1', isActive: false, status: 'TRIGGERED' });
    mockPut.mockResolvedValue(undefined);
    expect(await alertsApi.toggle('a1')).toBeNull();
    expect(mockPut.mock.calls[1]?.[1]).toBeUndefined();
  });

  it('an alert from an old server still has conditions and a summary', async () => {
    mockPost.mockResolvedValue({ _id: 'p1', symbol: 'EURUSD', direction: 'ABOVE', targetPrice: '1.1', isActive: true });
    const saved = await alertsApi.create({ symbol: 'eurusd', direction: 'ABOVE', targetPrice: '1.10000' });
    expect(saved.conditions).toEqual([{ left: { id: 'PRICE' }, operator: 'GREATER_THAN', rightKind: 'VALUE', value: 1.1 }]);
    expect(saved.summary).toBe('Price Greater Than 1.1');
    expect(saved.interval).toBe('1m');
    expect(saved.trigger).toBe('ONCE');
    expect(saved.status).toBe('ACTIVE');
  });
});
