import React, { act } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('expo-application', () => ({ nativeApplicationVersion: '2.1.0' }));
jest.mock('@/services/proofImage', () => ({ pickCompressedImage: jest.fn() }));
jest.mock('@/api/client', () => ({
  get: jest.fn(), post: jest.fn(), put: jest.fn(), patch: jest.fn(), del: jest.fn(), setSessionExpiredHandler: jest.fn(),
}));

/* eslint-disable import/first */
import { BrandLogo } from '@/components/common/BrandLogo';
import { NewTicketView } from '@/components/helpdesk/NewTicketView';
import { SERVICE_TIMES_DEFAULTS, useSiteContentStore } from '@/store/siteContentStore';
/* eslint-enable import/first */

/** The admin's values, on screen. */

interface Node { type: unknown; props: Record<string, unknown>; findAll(p: (n: Node) => boolean): Node[] }
interface Renderer { root: Node; toJSON(): unknown; unmount(): void }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { create } = require('react-test-renderer') as { create: (el: React.ReactElement) => Renderer };

const METRICS = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } };
const mount = async (el: React.ReactElement): Promise<Renderer> => {
  let r: Renderer | null = null;
  await act(async () => { r = create(<SafeAreaProvider initialMetrics={METRICS}>{el}</SafeAreaProvider>); });
  return r as unknown as Renderer;
};
const textOf = (node: unknown): string => {
  if (node == null) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf((node as { children?: unknown }).children ?? null);
};
const images = (r: Renderer): Node[] => r.root.findAll((x) => x.type === 'Image');

let rendered: Renderer | null = null;
afterEach(() => {
  if (rendered) act(() => rendered!.unmount());
  rendered = null;
  useSiteContentStore.setState({ brand: { name: 'Terminal', logoUrl: null }, serviceTimes: SERVICE_TIMES_DEFAULTS });
});

it("the new-ticket note promises the admin's support time", async () => {
  useSiteContentStore.setState({ serviceTimes: { ...SERVICE_TIMES_DEFAULTS, supportReply: '30 minutes' } });
  rendered = await mount(<NewTicketView onSubmitted={jest.fn()} onCancel={jest.fn()} />);
  expect(textOf(rendered.toJSON())).toContain('Average first response: 30 minutes.');
});

it("shows the admin's logo; with none set, or a broken one, no logo at all", async () => {
  useSiteContentStore.setState({ brand: { name: 'Acme Markets', logoUrl: 'https://cdn.example.com/acme.png' } });
  rendered = await mount(<BrandLogo variant="icon" height={40} />);
  const admin = images(rendered)[0]!;
  expect(admin.props.source).toEqual({ uri: 'https://cdn.example.com/acme.png' });
  expect(rendered.root.findAll((x) => x.props.accessibilityLabel === 'Acme Markets').length).toBeGreaterThan(0);

  // A logo that fails to load leaves nothing — the app ships no artwork of its own.
  await act(async () => { (admin.props.onError as () => void)(); });
  expect(images(rendered)).toHaveLength(0);
  expect(rendered.root.findAll((x) => x.props.accessibilityLabel === 'Acme Markets')).toHaveLength(0);

  act(() => rendered!.unmount());
  useSiteContentStore.setState({ brand: { name: 'Acme Markets', logoUrl: null } });
  rendered = await mount(<BrandLogo variant="full" height={40} />);
  expect(images(rendered)).toHaveLength(0);
  expect(rendered.root.findAll((x) => x.props.accessibilityLabel === 'Acme Markets')).toHaveLength(0);
});
