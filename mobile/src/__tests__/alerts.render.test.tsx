import React, { act } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('@/api/client', () => ({
  get: jest.fn(), post: jest.fn(), put: jest.fn(), patch: jest.fn(), del: jest.fn(), setSessionExpiredHandler: jest.fn(),
}));
const mockSubscriptions = new Map<string, (data: unknown) => void>();
jest.mock('@/websocket/WebSocketManager', () => ({
  wsManager: {
    subscribe: (channel: string, handler: (data: unknown) => void) => {
      mockSubscriptions.set(channel, handler);
      return () => mockSubscriptions.delete(channel);
    },
  },
}));

/* eslint-disable import/first */
import { alertsApi } from '@/api/alerts.api';
import { get, post } from '@/api/client';
import { GlobalAlertPopup } from '@/components/alerts/GlobalAlertPopup';
import { HtmlContent } from '@/components/common/HtmlContent';
import { useAuthStore } from '@/store/authStore';
import { classifyLink, parseHtml, textContent } from '@/utils/htmlParse';
/* eslint-enable import/first */

/**
 * Signals & Alerts — the admin's announcements (GlobalAlertPopup.jsx), the
 * HTML they are written in, and the web's "repeatable" price alert.
 */

interface Node { type: unknown; props: Record<string, unknown>; parent: Node | null; findAll(p: (n: Node) => boolean): Node[] }
interface Renderer { root: Node; toJSON(): unknown; unmount(): void }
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
// Always unmount — a failed assertion must not leave the popup's poll running.
afterEach(async () => {
  const r = mounted;
  mounted = null;
  if (r) await act(async () => { r.unmount(); });
});
/** Is the popup on screen? (toJSON() is the safe-area wrapper either way.) */
const popupShown = (r: Renderer): boolean =>
  r.root.findAll((x) => typeof x.type === 'string' && x.props.testID === 'global-alert').length > 0;
const textOf = (node: unknown): string => {
  if (node == null) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf((node as { children?: unknown }).children ?? null);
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

const mockGet = get as jest.Mock;
const mockPost = post as jest.Mock;

beforeEach(() => {
  mockGet.mockReset();
  mockPost.mockReset();
  mockSubscriptions.clear();
  useAuthStore.setState({ user: { id: 'u1', email: 't@x.com', role: 'USER' } } as never);
});

describe('the admin\'s announcements', () => {
  const pending = [
    { _id: 'a1', title: 'Exchange holiday', message: '<p>Markets are <strong>closed</strong> on Friday.</p>', priority: 'CRITICAL', repeatDisplay: false },
    { _id: 'a2', title: 'New feature', message: '<p>Try the Broker terminal.</p>', priority: 'INFO', repeatDisplay: true },
  ];

  it('one at a time in the server\'s order; OK acknowledges and the next one shows', async () => {
    mockGet.mockResolvedValue(pending);
    mockPost.mockResolvedValue({ ok: true });
    const r = await mount(<GlobalAlertPopup />);
    expect(mockGet).toHaveBeenCalledWith('/api/alerts/pending', {}, 'globalAlerts.pending');
    let text = textOf(r.toJSON());
    expect(text).toContain('CRITICAL');
    expect(text).toContain('1 of 2');
    expect(text).toContain('Markets are');
    expect(text).toContain('closed');
    await press(byText(r, 'OK'));
    expect(mockPost).toHaveBeenCalledWith('/api/alerts/a1/acknowledge', {}, {}, 'globalAlerts.acknowledge');
    text = textOf(r.toJSON());
    expect(text).toContain('New feature');
    expect(text).not.toContain('1 of 2');
  });

  it('a repeating announcement dismissed this session stays dismissed when the list is re-read', async () => {
    mockGet.mockResolvedValue([pending[1]]);
    mockPost.mockRejectedValue(new Error('offline'));
    const r = await mount(<GlobalAlertPopup />);
    await press(byText(r, 'OK'));
    expect(popupShown(r)).toBe(false);
    // The server still lists it (repeatDisplay) — an admin publishes, the app re-reads.
    await act(async () => { mockSubscriptions.get('alerts:refresh')?.({ at: Date.now() }); });
    await settle();
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(popupShown(r)).toBe(false);
  });

  it('signed out: nothing is asked for and nothing shows', async () => {
    useAuthStore.setState({ user: null } as never);
    const r = await mount(<GlobalAlertPopup />);
    expect(mockGet).not.toHaveBeenCalled();
    expect(popupShown(r)).toBe(false);
  });
});

describe('the admin\'s HTML', () => {
  it('scripts, styles and frames never reach the screen; text does', () => {
    const nodes = parseHtml('<p>Hi<script>alert(1)</script></p><style>p{}</style><iframe src="x"></iframe><p>&amp; bye</p>');
    expect(textContent(nodes)).toBe('Hi& bye');
  });

  it('links: an app path is the app\'s, http(s) leaves, javascript: is not followed', () => {
    expect(classifyLink('/wallet')).toEqual({ kind: 'internal', path: '/wallet' });
    expect(classifyLink('https://example.com')).toEqual({ kind: 'external', url: 'https://example.com' });
    expect(classifyLink('javascript:alert(1)')).toEqual({ kind: 'ignore' });
    expect(classifyLink('forexmt5://plans')).toEqual({ kind: 'internal', path: 'forexmt5://plans' });
  });

  it('a tapped app link goes to the screen\'s handler', async () => {
    const onInternalLink = jest.fn();
    const r = await mount(<HtmlContent html={'<p>See <a href="/plans">plans</a>.</p>'} onInternalLink={onInternalLink} />);
    const link = r.root.findAll((x) => x.props.accessibilityRole === 'link')[0];
    await press(link);
    expect(onInternalLink).toHaveBeenCalledWith('/plans');
  });
});

describe('a price alert', () => {
  it('"Repeat" travels as repeatable: true, and only when chosen (CreateAlertModal)', async () => {
    mockPost.mockResolvedValue({ _id: 'p1', symbol: 'EURUSD', direction: 'ABOVE', targetPrice: '1.1' });
    await alertsApi.create({ symbol: 'eurusd', direction: 'ABOVE', targetPrice: '1.10000', repeatable: true });
    await alertsApi.create({ symbol: 'eurusd', direction: 'BELOW', targetPrice: '1.05' });
    expect(mockPost.mock.calls[0]?.[1]).toEqual({ symbol: 'EURUSD', direction: 'ABOVE', targetPrice: '1.10000', repeatable: true });
    expect(mockPost.mock.calls[1]?.[1]).toEqual({ symbol: 'EURUSD', direction: 'BELOW', targetPrice: '1.05' });
  });
});
