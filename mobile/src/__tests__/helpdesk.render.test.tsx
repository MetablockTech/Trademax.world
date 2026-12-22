import React, { act } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('expo-application', () => ({ nativeApplicationVersion: '2.1.0' }));
jest.mock('@/services/proofImage', () => ({ pickCompressedImage: jest.fn() }));
jest.mock('@/api/account.extra.api', () => {
  const actual = jest.requireActual('@/api/account.extra.api');
  return { ...actual, helpdeskApi: { ...actual.helpdeskApi, openTicket: jest.fn() } };
});

/* eslint-disable import/first */
import { helpdeskApi } from '@/api/account.extra.api';
import { KnowledgeBaseView } from '@/components/helpdesk/KnowledgeBaseView';
import { NewTicketView } from '@/components/helpdesk/NewTicketView';
import { pickCompressedImage } from '@/services/proofImage';
import { useToastStore } from '@/store/toastStore';
import type { KbArticle } from '@/types/account';
/* eslint-enable import/first */

/**
 * The Helpdesk's New Ticket and Knowledge Base, mounted: what pressing Submit
 * sends, and what a trader can find and follow in the articles.
 */

interface Node { type: unknown; props: Record<string, unknown>; parent: Node | null; findAll(p: (n: Node) => boolean): Node[] }
interface Renderer { root: Node; toJSON(): unknown; unmount(): void }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { create } = require('react-test-renderer') as { create: (el: React.ReactElement) => Renderer };

const METRICS = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } };
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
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

const openTicket = helpdeskApi.openTicket as jest.Mock;
const pick = pickCompressedImage as jest.Mock;

beforeEach(() => {
  openTicket.mockReset();
  pick.mockReset();
  useToastStore.setState({ spec: null } as never);
});

describe('New ticket', () => {
  it('refuses without a category, then sends the chosen category, the trimmed text, the image and the build', async () => {
    openTicket.mockResolvedValue(undefined);
    pick.mockResolvedValue({ ok: true, image: { dataUrl: 'data:image/jpeg;base64,AAAA', uri: 'file:///shot.jpg', mimeType: 'image/jpeg', width: 10, height: 10 } });
    const onSubmitted = jest.fn();
    const r = await mount(<NewTicketView onSubmitted={onSubmitted} onCancel={jest.fn()} />);

    await type(r, 'e.g. Withdrawal stuck in PENDING', '  Withdrawal stuck  ');
    await type(r, 'What happened? What did you expect? Steps to reproduce?', 'It has been pending for two days.');
    await press(byText(r, 'Submit ticket'));
    expect(openTicket).not.toHaveBeenCalled();
    expect(useToastStore.getState().spec?.title).toBe('Please select a category.');

    await press(byText(r, '🤝 Support'));
    expect(textOf(r.toJSON())).toContain('Account or trade-specific help');
    await press(byText(r, 'Attach image'));
    expect(textOf(r.toJSON())).toContain('Remove');
    await press(byText(r, 'Submit ticket'));

    expect(openTicket).toHaveBeenCalledTimes(1);
    const [sent, version] = openTicket.mock.calls[0] as [Record<string, unknown>, string];
    expect(sent).toMatchObject({ category: 'SUPPORT', subject: '  Withdrawal stuck  ', message: 'It has been pending for two days.' });
    expect(sent.attachment).toEqual({ dataUrl: 'data:image/jpeg;base64,AAAA', name: expect.stringMatching(/^screenshot-\d+\.jpg$/) });
    expect(version).toBe('2.1.0');
    expect(useToastStore.getState().spec?.title).toBe("Ticket opened — we'll respond shortly");
    expect(onSubmitted).toHaveBeenCalledTimes(1);
    r.unmount();
  });

  it('a refused ticket keeps what was typed and says why', async () => {
    openTicket.mockRejectedValue({ kind: 'http', status: 400, message: 'Attachment too large — max 3 MB', retryable: false });
    const onSubmitted = jest.fn();
    const r = await mount(<NewTicketView onSubmitted={onSubmitted} onCancel={jest.fn()} />);
    await press(byText(r, '🐛 Bug Report'));
    await type(r, 'e.g. Withdrawal stuck in PENDING', 'Chart crash');
    await type(r, 'What happened? What did you expect? Steps to reproduce?', 'The chart closes when I zoom.');
    await press(byText(r, 'Submit ticket'));
    expect(useToastStore.getState().spec).toMatchObject({ tone: 'down', title: 'Ticket not sent', message: 'Attachment too large — max 3 MB' });
    expect(input(r, 'e.g. Withdrawal stuck in PENDING').props.value).toBe('Chart crash');
    expect(onSubmitted).not.toHaveBeenCalled();
    r.unmount();
  });
});

describe('Knowledge base', () => {
  const articles: KbArticle[] = [
    { id: 'kb-default-withdrawals', tag: 'Funds', q: 'How long do withdrawals take?', a: 'UPI: ≤ 2 hours.', link: '/wallet', videoUrl: null },
    // An article saved before the Partner / IB program was switched off still
    // links the old IB Room, which has no screen now.
    { id: 'kb-old-ib', tag: 'Affiliate', q: 'Where do I see my IB commissions?', a: 'IB Room.', link: '/ib-room', videoUrl: null },
    { id: 'kb-app', tag: 'General', q: 'Is there an app?', a: 'Download it.', link: '/download', videoUrl: null },
  ];

  it('opens an answer on tap and follows its link to the screen that does that job here', async () => {
    const onNavigate = jest.fn();
    const r = await mount(
      <KnowledgeBaseView articles={articles} loading={false} error={null} onRetry={jest.fn()} onOpenTicket={jest.fn()} onNavigate={onNavigate} />,
    );
    expect(textOf(r.toJSON())).not.toContain('UPI: ≤ 2 hours.');
    await press(byText(r, 'How long do withdrawals take?'));
    expect(textOf(r.toJSON())).toContain('UPI: ≤ 2 hours.');
    await press(byText(r, 'Go to Funds →'));
    expect(onNavigate).toHaveBeenCalledWith({ kind: 'more', screen: 'Funds' });
    // A page with no screen here — the old IB Room, the web's /download —
    // offers no link at all.
    await press(byText(r, 'Where do I see my IB commissions?'));
    expect(textOf(r.toJSON())).toContain('IB Room.');
    expect(byText(r, 'Go to Affiliate →')).toBeUndefined();
    expect(onNavigate).toHaveBeenCalledTimes(1);
    await press(byText(r, 'Is there an app?'));
    expect(textOf(r.toJSON())).toContain('Download it.');
    expect(byText(r, 'Go to General →')).toBeUndefined();
    r.unmount();
  });

  it('nothing matches → the way to a ticket', async () => {
    const onOpenTicket = jest.fn();
    const r = await mount(
      <KnowledgeBaseView articles={articles} loading={false} error={null} onRetry={jest.fn()} onOpenTicket={onOpenTicket} onNavigate={jest.fn()} />,
    );
    await type(r, 'e.g. margin, withdrawal, KYC', 'refund');
    expect(textOf(r.toJSON())).toContain('No articles match "refund"');
    await press(byText(r, 'Open a ticket'));
    expect(onOpenTicket).toHaveBeenCalledTimes(1);
    r.unmount();
  });
});
