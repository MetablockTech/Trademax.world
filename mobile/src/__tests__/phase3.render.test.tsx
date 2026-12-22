import React, { act } from 'react';
import { Linking, Share } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('expo-application', () => ({ nativeApplicationVersion: '2.1.0' }));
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
const mockNavigation = { navigate: jest.fn(), goBack: jest.fn(), dispatch: jest.fn(), getParent: jest.fn() };
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useNavigation: () => mockNavigation,
}));

/* eslint-disable import/first */
import { get, post } from '@/api/client';
import { ENV } from '@/constants/env';
import { CmsPageScreen } from '@/screens/cms/CmsPageScreen';
import { FeedbackScreen } from '@/screens/feedback/FeedbackScreen';
import { NewsArticleScreen } from '@/screens/news/NewsArticleScreen';
import { ReportsScreen } from '@/screens/reports/ReportsScreen';
import { useToastStore } from '@/store/toastStore';
/* eslint-enable import/first */

/**
 * Phase 3's new screens, mounted: what Leave Feedback sends, where a link in
 * an admin article goes, the members-only page, and a Reports export.
 */

interface Node { type: unknown; props: Record<string, unknown>; parent: Node | null; findAll(p: (n: Node) => boolean): Node[] }
interface Renderer { root: Node; toJSON(): unknown; unmount(): void }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { create } = require('react-test-renderer') as { create: (el: React.ReactElement) => Renderer };

const METRICS = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } };
const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};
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
const byLabel = (r: Renderer, label: string): Node | undefined =>
  r.root.findAll((x) => x.props.accessibilityLabel === label)[0];

const mockGet = get as jest.Mock;
const mockPost = post as jest.Mock;
/** A screen's navigation props: the shared mock, and the route params it would be opened with. */
const props = (params?: object): { navigation: never; route: never } => ({
  navigation: mockNavigation as never,
  route: { key: 'k', name: 'x', params } as never,
});

let rendered: Renderer | null = null;
beforeEach(() => {
  mockGet.mockReset();
  mockPost.mockReset();
  mockNavigation.navigate.mockReset();
  useToastStore.setState({ spec: null } as never);
});
afterEach(() => {
  if (rendered) act(() => rendered!.unmount());
  rendered = null;
});

describe('Leave Feedback', () => {
  const SUBJECT = 'One-line summary';
  const MESSAGE = 'Steps to reproduce, screenshot links, what you expected vs. saw…';

  it("refuses in the web's words, then sends category, rating and the page it came from", async () => {
    mockGet.mockResolvedValue([]);
    mockPost.mockResolvedValue({});
    rendered = await mount(<FeedbackScreen {...props()} />);
    const r = rendered;
    expect(mockGet).toHaveBeenCalledWith('/api/user/feedback', {}, 'helpdesk.tickets');

    await type(r, SUBJECT, 'ab');
    await press(byText(r, 'Send Feedback'));
    expect(useToastStore.getState().spec).toMatchObject({ tone: 'down', title: 'Subject too short' });
    expect(mockPost).not.toHaveBeenCalled();

    await press(byText(r, '🐛 Bug Report'));
    await type(r, SUBJECT, '  Chart freezes ');
    await type(r, MESSAGE, 'Zooming on the 1m chart freezes it.');
    await press(byLabel(r, 'Rate 3 stars'));
    expect(textOf(r.toJSON())).toContain('Average');
    await press(byText(r, 'Send Feedback'));

    expect(mockPost).toHaveBeenCalledWith(
      '/api/user/feedback',
      {
        category: 'BUG',
        subject: 'Chart freezes',
        message: 'Zooming on the 1m chart freezes it.',
        rating: 3,
        context: { page: '/feedback', appVersion: '2.1.0' },
      },
      {},
      'helpdesk.openTicket',
    );
    expect(useToastStore.getState().spec).toMatchObject({ tone: 'accent', title: 'Thanks — feedback received' });
    // Cleared for the next one — but the category stays, as on the web.
    expect(input(r, SUBJECT).props.value).toBe('');
  });

  it("shows the team's reply when it arrives live", async () => {
    mockGet.mockResolvedValue([{ _id: 't1', category: 'UX', subject: 'Tiny font', message: 'm', status: 'OPEN', rating: 2 }]);
    rendered = await mount(<FeedbackScreen {...props()} />);
    expect(textOf(rendered.toJSON())).toContain('★★');
    await act(async () => {
      mockSubscriptions.get('user:tickets')?.({ ticket: { _id: 't1', status: 'RESOLVED', adminReply: 'Bigger in 2.2' } });
    });
    await settle();
    const text = textOf(rendered.toJSON());
    expect(text).toContain('RESOLVED');
    expect(text).toContain('Bigger in 2.2');
  });
});

describe('News article and admin pages', () => {
  it('a link to a page this app has opens that screen; one it lacks opens the web page', async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    mockGet.mockResolvedValue({
      slug: 'rbi-holds', title: 'RBI holds rates', category: 'Markets', tags: ['rates'],
      content: '<p>See <a href="/plans">our plans</a> or <a href="/download">the app</a>.</p>',
    });
    rendered = await mount(<NewsArticleScreen {...props({ slug: 'RBI-Holds' })} />);
    const r = rendered;
    expect(mockGet).toHaveBeenCalledWith('/api/cms/news/rbi-holds', {}, 'news.article');
    expect(textOf(r.toJSON())).toContain('#rates');

    const links = r.root.findAll((x) => x.props.accessibilityRole === 'link' && typeof x.props.onPress === 'function');
    await press(links.find((l) => textOf(l.props.children) === 'our plans'));
    expect(mockNavigation.navigate).toHaveBeenCalledWith('Tabs', { screen: 'More', params: { screen: 'Plans', params: undefined } });

    await press(links.find((l) => textOf(l.props.children) === 'the app'));
    expect(open).toHaveBeenCalledWith(`${ENV.webOrigin}/download`);
    open.mockRestore();
  });

  it('an unpublished article says so', async () => {
    mockGet.mockRejectedValue({ kind: 'http', status: 404, code: 'NOT_FOUND', message: 'Article not found', retryable: false });
    rendered = await mount(<NewsArticleScreen {...props({ slug: 'gone' })} />);
    expect(textOf(rendered.toJSON())).toContain('Article not found');
  });

  it("a members-only page read without a session is the web's \"Members only\"", async () => {
    mockGet.mockRejectedValue({ kind: 'http', status: 401, code: 'AUTH_REQUIRED', message: 'Please sign in to view this page', retryable: false });
    rendered = await mount(<CmsPageScreen {...props({ slug: 'vip', title: 'VIP terms' })} />);
    const text = textOf(rendered.toJSON());
    expect(text).toContain('Members only');
    // The link's own label shows while it loads and when it cannot.
    expect(text).toContain('VIP terms');
  });
});

describe('Reports', () => {
  it('an export fetches the CSV for the chosen dates and hands it to the share sheet', async () => {
    const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' } as never);
    mockGet.mockImplementation((url: string) => {
      if (url === '/api/trading/positions/history') return Promise.resolve({ items: [], summary: { netPnl: 10, wins: 3, losses: 1 } });
      if (url === '/api/trading/orders/history') return Promise.resolve([]);
      if (url === '/api/reports/export/orders.csv') return Promise.resolve('Date,Symbol\n2026-10-01,EURUSD\n');
      return Promise.reject(new Error(`unexpected ${url}`));
    });
    rendered = await mount(<ReportsScreen {...props()} />);
    const r = rendered;
    expect(textOf(r.toJSON())).toContain('75.0%');

    // A backwards range is refused before any request.
    await type(r, 'dd/mm/yyyy', '10/10/2026');
    const toField = r.root.findAll((x) => x.type === 'TextInput' && x.props.placeholder === 'dd/mm/yyyy')[1]!;
    await act(async () => { (toField.props.onChangeText as (v: string) => void)('01/10/2026'); });
    await settle();
    expect(textOf(r.toJSON())).toContain('From must be on or before To.');

    await act(async () => { (toField.props.onChangeText as (v: string) => void)('31/10/2026'); });
    await settle();
    await press(byText(r, 'Orders CSV'));
    expect(mockGet).toHaveBeenCalledWith(
      '/api/reports/export/orders.csv',
      expect.objectContaining({
        params: { from: new Date('2026-10-10T00:00:00').toISOString(), to: new Date('2026-10-31T23:59:59').toISOString() },
        responseType: 'text',
      }),
      'reports.export.orders',
    );
    expect(share).toHaveBeenCalledWith({ title: 'orders.csv', message: 'Date,Symbol\n2026-10-01,EURUSD\n' });
    share.mockRestore();
  });
});
