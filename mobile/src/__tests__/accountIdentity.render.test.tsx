import React, { act } from 'react';
import type { DrawerContentComponentProps } from '@react-navigation/drawer';
import { SafeAreaProvider } from 'react-native-safe-area-context';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock('@/api/client', () => ({
  get: jest.fn(), post: jest.fn(), put: jest.fn(), patch: jest.fn(), del: jest.fn(), setSessionExpiredHandler: jest.fn(),
}));
jest.mock('@/services/secureStorage', () => ({
  secureStorage: { getTokens: jest.fn(async () => ({ accessToken: 'at', refreshToken: 'rt' })), clear: jest.fn(async () => undefined) },
}));
jest.mock('@/services/proofImage', () => ({ pickCompressedImage: jest.fn() }));
jest.mock('@/api/auth.api', () => ({ authApi: { resendVerification: jest.fn() } }));
jest.mock('@/api/kyc.api', () => ({ kycApi: { documents: jest.fn(), upload: jest.fn() } }));

/* eslint-disable import/first */
import { SymbolCountHint } from '@/components/quotes/SymbolCountHint';
import { DrawerContent } from '@/navigation/DrawerContent';
import { ProfileScreen } from '@/screens/profile/ProfileScreen';
import { useAuthStore } from '@/store/authStore';
import { useSiteContentStore } from '@/store/siteContentStore';
import { displayEmail, isPlaceholderEmail, loginIdOf, serverNameOf } from '@/utils/accountIdentity';
import { RECOMMENDED_MAX_SYMBOLS, symbolCountHint } from '@/utils/symbolCount';
/* eslint-enable import/first */

/**
 * The sign-in identity (Login ID + Server) in the drawer and on Profile, the
 * desk's placeholder email never shown, and the 15–20 symbols hint.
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

const DESK_EMAIL = 'client.1733700000000a1b2@desk.invalid';
const signIn = (over: Record<string, unknown> = {}): void => {
  useAuthStore.setState({
    user: {
      id: 'u1', userUid: 'USR100245', email: DESK_EMAIL, emailVerified: false, role: 'USER', twoFactorEnabled: false,
      kycStatus: 'NOT_SUBMITTED', name: 'Asha Rao', ...over,
    },
    restore: jest.fn(async () => {}),
  } as never);
};

let rendered: Renderer | null = null;
beforeEach(() => {
  useSiteContentStore.setState({ brand: { name: 'Acme Markets', logoUrl: null } } as never);
});
afterEach(() => {
  if (rendered) act(() => rendered?.unmount());
  rendered = null;
});

describe('identity helpers', () => {
  it('a desk placeholder email is never an address to show', () => {
    expect(isPlaceholderEmail(DESK_EMAIL)).toBe(true);
    expect(isPlaceholderEmail(' Client.X@DESK.INVALID ')).toBe(true);
    expect(isPlaceholderEmail('trader@example.com')).toBe(false);
    expect(isPlaceholderEmail(null)).toBe(false);
    expect(displayEmail(DESK_EMAIL)).toBeNull();
    expect(displayEmail(' trader@example.com ')).toBe('trader@example.com');
    expect(displayEmail('')).toBeNull();
    expect(displayEmail(undefined)).toBeNull();
  });

  it('Login ID is the user id; Server is the brand name, or a dash', () => {
    expect(loginIdOf({ userUid: ' USR100245 ' })).toBe('USR100245');
    expect(loginIdOf({ userUid: null })).toBeNull();
    expect(loginIdOf(null)).toBeNull();
    expect(serverNameOf(' Acme Markets ')).toBe('Acme Markets');
    expect(serverNameOf('')).toBe('—');
    expect(serverNameOf(null)).toBe('—');
  });

  it('the symbol hint appears only past 20', () => {
    expect(RECOMMENDED_MAX_SYMBOLS).toBe(20);
    expect(symbolCountHint(0)).toBeNull();
    expect(symbolCountHint(20)).toBeNull();
    expect(symbolCountHint(21)).toBe('You have 21 symbols in Quotes. For better app performance, keep only 15–20.');
  });
});

describe('the 15–20 symbols hint', () => {
  it('renders nothing at 20 and a non-blocking note at 21', async () => {
    rendered = await mount(<SymbolCountHint count={20} />);
    expect(textOf(rendered.toJSON())).not.toContain('keep only 15–20');
    act(() => rendered?.unmount());

    rendered = await mount(<SymbolCountHint count={21} />);
    const text = textOf(rendered.toJSON());
    expect(text).toContain('You have 21 symbols in Quotes');
    expect(text).toContain('keep only 15–20');
    // A note, not a gate: nothing to press, nothing to dismiss.
    expect(rendered.root.findAll((x) => typeof x.props.onPress === 'function')).toHaveLength(0);
  });
});

describe('Profile', () => {
  const props = { navigation: { goBack: jest.fn() } as never, route: { key: 'p', name: 'Profile' } as never };

  it('shows the Login ID and Server, and hides a placeholder email and its verify prompt', async () => {
    signIn();
    rendered = await mount(<ProfileScreen {...props} />);
    const text = textOf(rendered.toJSON());
    expect(text).toContain('Login ID');
    expect(text).toContain('USR100245');
    expect(text).toContain('Server');
    expect(text).toContain('Acme Markets');
    expect(text).not.toContain('desk.invalid');
    expect(text).not.toContain('Email verified');
    expect(text).not.toContain('Resend verification email');
  });

  it('a real email still shows, with its verify prompt', async () => {
    signIn({ email: 'trader@example.com' });
    rendered = await mount(<ProfileScreen {...props} />);
    const text = textOf(rendered.toJSON());
    expect(text).toContain('trader@example.com');
    expect(text).toContain('Email verified');
    expect(text).toContain('Resend verification email');
  });
});

describe('drawer header', () => {
  const drawerProps = (navigation: object): DrawerContentComponentProps =>
    ({ navigation, state: {}, descriptors: {} }) as unknown as DrawerContentComponentProps;

  it('shows "Login ID: <id>" and "Server: <brand>"', async () => {
    signIn();
    const navigation = { navigate: jest.fn(), dispatch: jest.fn() };
    rendered = await mount(<DrawerContent {...drawerProps(navigation)} />);
    const text = textOf(rendered.toJSON());
    expect(text).toContain('Login ID: USR100245');
    expect(text).toContain('Server: Acme Markets');
    expect(text).not.toContain('desk.invalid');
    // The Partner / IB row is gone with the program.
    expect(text).not.toMatch(/Partner/);
  });

  it('a user with no id yet reads as a dash, not "undefined"', async () => {
    signIn({ userUid: null });
    rendered = await mount(<DrawerContent {...drawerProps({ navigate: jest.fn(), dispatch: jest.fn() })} />);
    expect(textOf(rendered.toJSON())).toContain('Login ID: —');
  });
});
