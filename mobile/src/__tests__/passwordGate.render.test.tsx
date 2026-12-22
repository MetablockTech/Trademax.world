import React, { act } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('@/api/client', () => ({
  get: jest.fn(async () => null), post: jest.fn(async () => null), put: jest.fn(), patch: jest.fn(), del: jest.fn(), setSessionExpiredHandler: jest.fn(),
}));
jest.mock('@/services/secureStorage', () => ({
  secureStorage: {
    getTokens: jest.fn(async () => ({ accessToken: 'a', refreshToken: 'r-this-device' })),
    clear: jest.fn(async () => undefined),
    saveTokens: jest.fn(async () => undefined),
  },
}));
jest.mock('@/websocket/marketData', () => ({ startMarketData: jest.fn(), stopMarketData: jest.fn() }));
jest.mock('@/websocket/WebSocketManager', () => ({ wsManager: { subscribe: () => () => undefined } }));
jest.mock('@/hooks/useReconciliation', () => ({ useReconciliation: jest.fn() }));
jest.mock('@/services/fxPersist', () => ({ startFxPersistence: jest.fn(async () => undefined) }));
jest.mock('@/navigation/DrawerNavigator', () => {
  const { Text } = jest.requireActual('react-native');
  return { DrawerNavigator: () => <Text>TRADER TERMINAL</Text> };
});
jest.mock('@/navigation/ManagerNavigator', () => {
  const { Text } = jest.requireActual('react-native');
  return { ManagerNavigator: () => <Text>MANAGER AREA</Text> };
});
jest.mock('@/screens/trade/OrderTicketScreen', () => ({ OrderTicketScreen: () => null }));

/* eslint-disable import/first */
import { get, post } from '@/api/client';
import { RootNavigator } from '@/navigation/RootNavigator';
import { notifyPasswordChangeRequired } from '@/services/passwordGate';
import { useAccountStore } from '@/store/accountStore';
import { useAuthStore } from '@/store/authStore';
import { useInstrumentsStore } from '@/store/instrumentsStore';
import { useSettingsStore } from '@/store/settingsStore';
import { startMarketData } from '@/websocket/marketData';
/* eslint-enable import/first */

/**
 * A desk-issued password (the Manager opened the account or reset it) must
 * be replaced before anything else: the signed-in account carries
 * `mustChangePassword`, and the app shows ONLY "Set a new password" — no
 * trader terminal, no manager area, nothing started behind it — until the
 * server accepted a new password. Any 403 PASSWORD_CHANGE_REQUIRED puts a
 * running session on the same screen.
 */

interface Node { type: unknown; props: Record<string, unknown>; parent: Node | null; findAll(p: (n: Node) => boolean): Node[] }
interface Renderer { root: Node; toJSON(): unknown; unmount(): void }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { create } = require('react-test-renderer') as { create: (el: React.ReactElement) => Renderer };

const METRICS = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } };
const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};
const textOf = (node: unknown): string => {
  if (node == null) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf((node as { children?: unknown }).children ?? null);
};
const field = (r: Renderer, label: string): Node => {
  const n = r.root.findAll((x) => x.type === 'TextInput' && x.props.accessibilityLabel === label)[0];
  if (!n) throw new Error(`no field ${label}`);
  return n;
};
const typeInto = async (r: Renderer, label: string, value: string): Promise<void> => {
  await act(async () => { (field(r, label).props.onChangeText as (v: string) => void)(value); });
  await settle();
};
const pressText = async (r: Renderer, text: string): Promise<void> => {
  let n: Node | null | undefined = r.root.findAll((x) => typeof x.type === 'string' && x.props.children === text)[0];
  while (n && typeof n.props.onPress !== 'function') n = n.parent;
  if (!n) throw new Error(`nothing pressable: ${text}`);
  await act(async () => { (n?.props.onPress as () => void)(); });
  await settle();
};

const loadAccounts = jest.fn(async () => undefined);
const loadInstruments = jest.fn(async () => undefined);
const mockGet = get as unknown as jest.Mock;
const mockPost = post as unknown as jest.Mock;

type U = { id: string; email: string; role: string; userUid?: string; mustChangePassword?: boolean };
const mountAs = async (user: U, mustChangePassword: boolean): Promise<Renderer> => {
  await act(async () => {
    useAuthStore.setState({ status: 'authenticated', user, roleHint: null, mustChangePassword, restore: jest.fn(async () => undefined) } as never);
  });
  let r: Renderer | null = null;
  await act(async () => {
    r = create(<SafeAreaProvider initialMetrics={METRICS}><RootNavigator /></SafeAreaProvider>);
  });
  await settle();
  return r as unknown as Renderer;
};
const textNow = (r: Renderer): string => textOf(r.toJSON());

beforeEach(() => {
  jest.clearAllMocks();
  mockGet.mockImplementation(async () => null);
  mockPost.mockImplementation(async () => null);
  useSettingsStore.setState({ hydrated: true } as never);
  useAccountStore.setState({ loadAccounts } as never);
  useInstrumentsStore.setState({ load: loadInstruments } as never);
});

const CLIENT: U = { id: 'u1', email: 'client.x@desk.invalid', role: 'USER', userUid: 'USR100020', mustChangePassword: true };

describe('the forced "Set a new password" gate', () => {
  it('a flagged client sees only the set-password screen; the terminal never starts', async () => {
    const r = await mountAs(CLIENT, true);
    const text = textNow(r);
    expect(text).toContain('Set a new password');
    expect(text).toContain('Signed in as USR100020');
    expect(text).not.toContain('TRADER TERMINAL');
    expect(startMarketData).not.toHaveBeenCalled();
    expect(loadAccounts).not.toHaveBeenCalled();
    expect(loadInstruments).not.toHaveBeenCalled();
    await act(async () => r.unmount());
  });

  it('applies to a manager too — the manager area waits', async () => {
    const r = await mountAs({ id: 'm1', email: 'mgr@example.com', role: 'MANAGER', mustChangePassword: true }, true);
    expect(textNow(r)).toContain('Set a new password');
    expect(textNow(r)).not.toContain('MANAGER AREA');
    await act(async () => r.unmount());
  });

  it('an unflagged session is untouched', async () => {
    const r = await mountAs({ ...CLIENT, mustChangePassword: false }, false);
    expect(textNow(r)).toContain('TRADER TERMINAL');
    expect(textNow(r)).not.toContain('Set a new password');
    await act(async () => r.unmount());
  });

  it('setting a new password sends the change (keeping this device signed in) and lifts the gate', async () => {
    mockPost.mockImplementation(async () => ({ ok: true, message: 'Password changed.', mustChangePassword: false }));
    mockGet.mockImplementation(async (url: string) =>
      (url === '/api/auth/me' ? { _id: 'u1', email: CLIENT.email, role: 'USER', userUid: 'USR100020', mustChangePassword: false } : null));
    const r = await mountAs(CLIENT, true);

    await typeInto(r, 'Current password', 'Start123');
    await typeInto(r, 'New password', 'Mine!2026x');
    await typeInto(r, 'Confirm new password', 'Mine!2026x');
    await pressText(r, 'Set password');

    expect(mockPost).toHaveBeenCalledWith(
      '/api/auth/change-password',
      { currentPassword: 'Start123', newPassword: 'Mine!2026x', keepRefreshToken: 'r-this-device' },
      {},
      'auth.changePassword',
    );
    expect(useAuthStore.getState().mustChangePassword).toBe(false);
    expect(textNow(r)).toContain('TRADER TERMINAL');
    expect(textNow(r)).not.toContain('Set a new password');
    expect(startMarketData).toHaveBeenCalledTimes(1);
    await act(async () => r.unmount());
  });

  it('a wrong current password keeps the gate and says so on the field', async () => {
    mockPost.mockImplementation(async () => {
      throw { kind: 'validation', message: 'Current password is incorrect', code: 'INVALID_CURRENT_PASSWORD', status: 400, retryable: false };
    });
    const r = await mountAs(CLIENT, true);
    await typeInto(r, 'Current password', 'Wrong123');
    await typeInto(r, 'New password', 'Mine!2026x');
    await typeInto(r, 'Confirm new password', 'Mine!2026x');
    await pressText(r, 'Set password');

    expect(textNow(r)).toContain('Current password is incorrect');
    expect(textNow(r)).toContain('Set a new password');
    expect(useAuthStore.getState().mustChangePassword).toBe(true);
    await act(async () => r.unmount());
  });

  it('the new password must differ from the issued one — refused before any request', async () => {
    const r = await mountAs(CLIENT, true);
    await typeInto(r, 'Current password', 'Mine!2026x');
    await typeInto(r, 'New password', 'Mine!2026x');
    await typeInto(r, 'Confirm new password', 'Mine!2026x');
    await pressText(r, 'Set password');

    expect(mockPost).not.toHaveBeenCalled();
    expect(textNow(r)).toContain('Choose a password different from the current one');
    await act(async () => r.unmount());
  });

  it('a 403 PASSWORD_CHANGE_REQUIRED mid-session puts the running app on the gate', async () => {
    const r = await mountAs({ ...CLIENT, mustChangePassword: false }, false);
    expect(textNow(r)).toContain('TRADER TERMINAL');

    await act(async () => { notifyPasswordChangeRequired(); });
    await settle();

    expect(useAuthStore.getState().mustChangePassword).toBe(true);
    expect(textNow(r)).toContain('Set a new password');
    expect(textNow(r)).not.toContain('TRADER TERMINAL');
    await act(async () => r.unmount());
  });

  it('signing out from the gate leaves no flag behind', async () => {
    const r = await mountAs(CLIENT, true);
    await pressText(r, 'Sign out');
    expect(useAuthStore.getState().status).toBe('unauthenticated');
    expect(useAuthStore.getState().mustChangePassword).toBe(false);
    await act(async () => r.unmount());
  });
});
