// The drawer sits on gesture-handler, whose native module jest does not have;
// its own jest setup stands in. First, before anything imports the drawer.
import 'react-native-gesture-handler/jestSetup';
import { NavigationContainer } from '@react-navigation/native';
import * as Clipboard from 'expo-clipboard';
import React, { act } from 'react';
import { Share } from 'react-native';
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
jest.mock('@/websocket/WebSocketManager', () => ({ wsManager: { subscribe: () => () => undefined } }));

/* eslint-disable import/first */
import { get, post } from '@/api/client';
import { ManagerNavigator } from '@/navigation/ManagerNavigator';
import { useAuthStore } from '@/store/authStore';
import { useMyUsersStore } from '@/store/myUsersStore';
import { useSiteContentStore } from '@/store/siteContentStore';
import { useToastStore } from '@/store/toastStore';
/* eslint-enable import/first */

/**
 * The manager area, mounted for real — navigator, drawer and screens — and
 * driven the way a manager would: the list, New client → the welcome message
 * with Share and Copy, Reset password, and the screen that replaces the list
 * when the admin has not given them User Management.
 */

interface Node { type: unknown; props: Record<string, unknown>; parent: Node | null; findAll(p: (n: Node) => boolean): Node[] }
interface Renderer { root: Node; toJSON(): unknown; unmount(): void }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { create } = require('react-test-renderer') as { create: (el: React.ReactElement) => Renderer };

const METRICS = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } };
const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};
const textOf = (node: unknown): string => {
  if (node == null) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf((node as { children?: unknown }).children ?? null);
};
const inputs = (r: Renderer, placeholder: string): Node[] =>
  r.root.findAll((x) => x.type === 'TextInput' && x.props.placeholder === placeholder);
const type = async (r: Renderer, placeholder: string, value: string): Promise<void> => {
  const all = inputs(r, placeholder);
  const n = all[all.length - 1];
  if (!n) throw new Error(`no input "${placeholder}"`);
  await act(async () => { (n.props.onChangeText as (v: string) => void)(value); });
  await settle();
};
const pressable = (node: Node | undefined): Node | null => {
  let n: Node | null | undefined = node;
  while (n && typeof n.props.onPress !== 'function') n = n.parent;
  return n ?? null;
};
const press = async (node: Node | undefined): Promise<void> => {
  const n = pressable(node);
  if (!n) throw new Error('nothing pressable');
  await act(async () => { (n.props.onPress as () => void)(); });
  await settle();
};
/** The LAST match: a pushed screen renders above the ones under it. */
const byText = (r: Renderer, text: string): Node | undefined => {
  const all = r.root.findAll((x) => typeof x.type === 'string' && x.props.children === text);
  return all[all.length - 1];
};
const isDisabled = (node: Node | undefined): boolean => pressable(node)?.props.disabled === true;

const mockGet = get as jest.Mock;
const mockPost = post as jest.Mock;

const USERS_PAGE = {
  items: [
    { _id: 'u1', firstName: 'Ravi', lastName: 'Kumar', email: 'ravi@example.com', phone: '+919876543210', userUid: 'USR100245', isActive: true, kycStatus: 'APPROVED', createdAt: '2026-11-20T09:30:00.000Z' },
    { _id: 'u2', firstName: 'Asha', lastName: '', email: 'client.abc@desk.invalid', userUid: 'USR100246', isActive: false, kycStatus: 'PENDING', createdAt: '2026-11-21T09:30:00.000Z' },
  ],
  total: 2,
  page: 1,
  limit: 30,
};
const APP_LINK = 'https://acme.example/app.apk';

/** The server, by path. `users` decides what the list call answers. */
let users: () => Promise<unknown>;
const routeGets = (): void => {
  mockGet.mockImplementation((url: string) => {
    if (url === '/api/hierarchy/users') return users();
    if (url === '/api/cms/app-download') return Promise.resolve({ url: APP_LINK, version: '1.0', qr: 'data:', links: [] });
    return Promise.resolve([]);
  });
};

let rendered: Renderer | null = null;
const mount = async (): Promise<Renderer> => {
  await act(async () => {
    rendered = create(
      <SafeAreaProvider initialMetrics={METRICS}>
        <NavigationContainer>
          <ManagerNavigator />
        </NavigationContainer>
      </SafeAreaProvider>,
    );
  });
  await settle();
  return rendered as unknown as Renderer;
};

beforeEach(() => {
  mockGet.mockReset();
  mockPost.mockReset();
  (Clipboard.setStringAsync as jest.Mock).mockClear();
  users = () => Promise.resolve(USERS_PAGE);
  routeGets();
  useMyUsersStore.getState().reset();
  useToastStore.setState({ spec: null } as never);
  useSiteContentStore.setState({ brand: { name: 'Acme Markets', logoUrl: null } } as never);
  useAuthStore.setState({
    status: 'authenticated',
    user: { id: 'm1', email: 'manager@example.com', name: 'Meera Shah', role: 'MANAGER', userUid: 'USR900001' },
    roleHint: null,
  } as never);
});

afterEach(async () => {
  if (rendered) await act(async () => rendered?.unmount());
  rendered = null;
});

describe('My Users', () => {
  it("lists the manager's clients: name, Login ID, status, and never the placeholder email", async () => {
    const r = await mount();
    const text = textOf(r.toJSON());
    expect(text).toContain('My Users');
    expect(text).toContain('2 clients');
    expect(text).toContain('Ravi Kumar');
    expect(text).toContain('USR100245');
    expect(text).toContain('ravi@example.com · +919876543210');
    expect(text).toContain('Inactive');
    expect(text).not.toContain('desk.invalid');
    expect(mockGet).toHaveBeenCalledWith('/api/hierarchy/users', { params: { page: 1, limit: 30 } }, 'hierarchy.users');
  });

  it('searches on the server', async () => {
    const r = await mount();
    await type(r, 'Search name, email or phone', 'ravi');
    const field = inputs(r, 'Search name, email or phone')[0];
    await act(async () => { (field?.props.onSubmitEditing as () => void)(); });
    await settle();
    expect(mockGet).toHaveBeenLastCalledWith('/api/hierarchy/users', { params: { page: 1, limit: 30, search: 'ravi' } }, 'hierarchy.users');
  });

  it('without User Management: says to ask the admin — no error, no list, no New client', async () => {
    users = () => Promise.reject({ kind: 'forbidden', status: 403, code: 'PERMISSION_DENIED', message: 'This module is disabled for your account', retryable: false });
    const r = await mount();
    const text = textOf(r.toJSON());
    expect(text).toContain('User Management is off');
    expect(text).toContain('Ask your admin to enable User Management for you.');
    expect(text).not.toContain('Something needs attention');
    expect(byText(r, '+ New')).toBeUndefined();

    // The admin switches it on; "Check again" lets the list in.
    users = () => Promise.resolve(USERS_PAGE);
    await press(byText(r, 'Check again'));
    expect(textOf(r.toJSON())).toContain('Ravi Kumar');
  });

  it("manager access switched off: says so and offers Log out", async () => {
    users = () => Promise.reject({ kind: 'forbidden', status: 403, code: 'MANAGER_DISABLED', message: 'Manager access has been disabled. Contact your administrator.', retryable: false });
    const r = await mount();
    expect(textOf(r.toJSON())).toContain('Manager access disabled');
    expect(byText(r, 'Log out')).toBeDefined();
  });

  it('an outage is an error with a retry, not an empty book', async () => {
    users = () => Promise.reject({ kind: 'network', message: 'No connection. Check your internet and try again.', retryable: true });
    const r = await mount();
    const text = textOf(r.toJSON());
    expect(text).toContain('No connection. Check your internet and try again.');
    expect(text).not.toContain('No users assigned to you yet');
    expect(byText(r, 'Try again')).toBeDefined();
  });

  it('no clients yet: the empty state offers New client', async () => {
    users = () => Promise.resolve({ items: [], total: 0, page: 1, limit: 30 });
    const r = await mount();
    expect(textOf(r.toJSON())).toContain('No users assigned to you yet');
    expect(byText(r, 'New client')).toBeDefined();
  });
});

describe('New client → the welcome message', () => {
  const CREATED = {
    userId: 'u9', loginId: 'USR100247', accountNumber: 'TA123456789', password: 'k7Pq2wXz', passwordGenerated: true,
    name: 'Neha Rao', email: null, leverage: 100, amount: 1500, currency: 'USD',
  };

  it('needs a first name, checks the rest, then shows the credentials with Share and Copy', async () => {
    mockPost.mockResolvedValue(CREATED);
    const r = await mount();
    await press(byText(r, '+ New'));
    expect(textOf(r.toJSON())).toContain('Opens a live account');
    expect(isDisabled(byText(r, 'Create client'))).toBe(true);

    await type(r, 'First name', 'Neha');
    await type(r, 'Last name', 'Rao');
    await type(r, 'Login ID works without it', 'neha@');
    await type(r, '0', '1500');
    await press(byText(r, 'Create client'));
    expect(mockPost).not.toHaveBeenCalled();
    expect(textOf(r.toJSON())).toContain('Enter a valid email, or leave it blank.');

    await type(r, 'Login ID works without it', '');
    await press(byText(r, 'Create client'));
    expect(mockPost).toHaveBeenCalledWith(
      '/api/hierarchy/clients',
      { firstName: 'Neha', lastName: 'Rao', leverage: 100, amount: 1500 },
      {},
      'hierarchy.createClient',
    );

    const text = textOf(r.toJSON());
    expect(text).toContain('Client created');
    expect(text).toContain('USR100247');
    expect(text).toContain('k7Pq2wXz');
    expect(text).toContain('TA123456789');
    expect(text).toContain('🏢 Broker (Server) : Acme Markets');
    expect(text).toContain('👤 Login ID : USR100247  (Account TA123456789)');
    expect(text).toContain(`👉 ${APP_LINK}`);

    const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' } as never);
    await press(byText(r, 'Share'));
    const shared = (share.mock.calls[0]?.[0] as { message: string }).message;
    expect(shared).toContain('🔒 Password : k7Pq2wXz');
    expect(shared).toContain(`💰 Amount : ${(1500).toLocaleString()} USD`);

    await press(byText(r, 'Copy message'));
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith(shared);
    expect(useToastStore.getState().spec?.title).toBe('Welcome message copied');
    share.mockRestore();

    // The list behind was re-read so the new client is there on the way back.
    expect(mockGet.mock.calls.filter((c) => c[0] === '/api/hierarchy/users').length).toBeGreaterThanOrEqual(2);
  });

  it("the server's refusals land where they belong", async () => {
    const r = await mount();
    await press(byText(r, '+ New'));
    await type(r, 'First name', 'Neha');
    await type(r, 'Login ID works without it', 'taken@example.com');

    mockPost.mockRejectedValueOnce({ kind: 'rejected', status: 409, code: 'EMAIL_TAKEN', message: 'A user with this email already exists.', retryable: false });
    await press(byText(r, 'Create client'));
    expect(textOf(r.toJSON())).toContain('A user with this email already exists.');

    mockPost.mockRejectedValueOnce({ kind: 'forbidden', status: 403, code: 'PERMISSION_DENIED', message: 'This module is disabled for your account', retryable: false });
    await press(byText(r, 'Create client'));
    expect(textOf(r.toJSON())).toContain('Ask your admin to enable User Management for you.');

    mockPost.mockRejectedValueOnce({ kind: 'timeout', message: 'The server took too long to respond. Please try again.', retryable: true });
    await press(byText(r, 'Create client'));
    expect(textOf(r.toJSON())).toContain('the client may have been created. Check My Users before trying again.');
  });
});

describe('Reset password', () => {
  it('a generated password by default; the message carries no amount', async () => {
    mockPost.mockResolvedValue({ userId: 'u1', loginId: 'USR100245', accountNumber: 'TA100', password: 'Gen3ratd', passwordGenerated: true, name: 'Ravi Kumar' });
    const r = await mount();
    const resets = r.root.findAll((x) => typeof x.type === 'string' && x.props.children === 'Reset password');
    await press(resets[0]);
    expect(textOf(r.toJSON())).toContain('signed out on every device');

    await type(r, 'Leave blank to generate one', 'abc');
    await press(byText(r, 'Reset password'));
    expect(mockPost).not.toHaveBeenCalled();
    expect(textOf(r.toJSON())).toContain('The password must be 6 to 64 characters.');

    await type(r, 'Leave blank to generate one', '');
    await press(byText(r, 'Reset password'));
    expect(mockPost).toHaveBeenCalledWith('/api/hierarchy/clients/u1/reset-password', {}, {}, 'hierarchy.resetClientPassword');

    const text = textOf(r.toJSON());
    expect(text).toContain('Password reset');
    expect(text).toContain('Gen3ratd');
    expect(text).toContain('💰 Amount : —');
  });
});

describe('Add funds', () => {
  const withDeposits = (on: boolean): void => {
    useAuthStore.setState({
      user: { id: 'm1', email: 'manager@example.com', name: 'Meera Shah', role: 'MANAGER', userUid: 'USR900001', managerPermissions: { USER_MANAGEMENT: true, DEPOSITS: on } },
    } as never);
  };

  it('only offered when the admin gave the manager Add Funds (DEPOSITS)', async () => {
    withDeposits(false);
    const r = await mount();
    expect(byText(r, 'Add funds')).toBeUndefined();
  });

  it("credits the client's account and shows the new balance", async () => {
    withDeposits(true);
    mockPost.mockResolvedValue({ userId: 'u1', loginId: 'USR100245', name: 'Ravi Kumar', accountId: 'a1', accountNumber: 'TA100', amount: 250.5, currency: 'USD', balance: 1250.5 });
    const r = await mount();
    const buttons = r.root.findAll((x) => typeof x.type === 'string' && x.props.children === 'Add funds');
    await press(buttons[0]);
    expect(textOf(r.toJSON())).toContain('USR100245');

    await type(r, '0.00', '0');
    await press(byText(r, 'Add funds'));
    expect(mockPost).not.toHaveBeenCalled();

    await type(r, '0.00', '250.50');
    await type(r, 'e.g. cash received', 'cash at desk');
    await press(byText(r, 'Add funds'));
    expect(mockPost).toHaveBeenCalledWith('/api/hierarchy/clients/u1/add-funds', { amount: 250.5, note: 'cash at desk' }, {}, 'hierarchy.addFunds');
    const text = textOf(r.toJSON());
    expect(text).toContain('Funds added');
    expect(text).toContain('TA100');
  });

  it('switched off by the admin meanwhile: says so', async () => {
    withDeposits(true);
    mockPost.mockRejectedValueOnce({ kind: 'forbidden', status: 403, code: 'PERMISSION_DENIED', message: 'This module is disabled for your account', retryable: false });
    const r = await mount();
    const buttons = r.root.findAll((x) => typeof x.type === 'string' && x.props.children === 'Add funds');
    await press(buttons[0]);
    await type(r, '0.00', '100');
    await press(byText(r, 'Add funds'));
    expect(textOf(r.toJSON())).toContain('Ask your admin to enable Add Funds for you.');
  });
});

describe('Profile & security', () => {
  it('shows who is signed in and offers Log out', async () => {
    const r = await mount();
    const logout = jest.fn(async () => undefined);
    await act(async () => { useAuthStore.setState({ logout } as never); });
    await press(byText(r, 'Profile & security'));
    const text = textOf(r.toJSON());
    expect(text).toContain('manager@example.com');
    expect(text).toContain('USR900001');
    await press(byText(r, 'Log out'));
    expect(logout).toHaveBeenCalled();
  });
});
