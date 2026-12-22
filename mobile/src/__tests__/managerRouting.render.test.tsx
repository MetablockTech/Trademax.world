import React, { act } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('@/api/client', () => ({
  get: jest.fn(async () => null), post: jest.fn(async () => null), put: jest.fn(), patch: jest.fn(), del: jest.fn(), setSessionExpiredHandler: jest.fn(),
}));
jest.mock('@/services/secureStorage', () => ({
  secureStorage: { getTokens: jest.fn(async () => null), clear: jest.fn(async () => undefined), saveTokens: jest.fn(async () => undefined) },
}));
jest.mock('@/websocket/marketData', () => ({ startMarketData: jest.fn(), stopMarketData: jest.fn() }));
jest.mock('@/websocket/WebSocketManager', () => ({ wsManager: { subscribe: () => () => undefined } }));
jest.mock('@/hooks/useReconciliation', () => ({ useReconciliation: jest.fn() }));
jest.mock('@/services/fxPersist', () => ({ startFxPersistence: jest.fn(async () => undefined) }));
// The two signed-in shells, as markers: what is pinned here is which one
// RootNavigator mounts for a role, and what the trader shell starts.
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
import { RootNavigator } from '@/navigation/RootNavigator';
import { useAccountStore } from '@/store/accountStore';
import { useAuthStore } from '@/store/authStore';
import { useInstrumentsStore } from '@/store/instrumentsStore';
import { useSettingsStore } from '@/store/settingsStore';
import { startMarketData } from '@/websocket/marketData';
/* eslint-enable import/first */

/**
 * Which app a signed-in account lands in. A MANAGER gets the manager area
 * and NOTHING of the trading terminal starts — no market-data socket, no
 * accounts load, no instruments load; every other role keeps the terminal.
 */

interface Renderer { toJSON(): unknown; unmount(): void }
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

const loadAccounts = jest.fn(async () => undefined);
const loadInstruments = jest.fn(async () => undefined);

const mountAs = async (state: { user: { id: string; email: string; role: string } | null; roleHint?: string | null }): Promise<{ r: Renderer; text: string }> => {
  await act(async () => {
    useAuthStore.setState({ status: 'authenticated', user: state.user, roleHint: state.roleHint ?? null, restore: jest.fn(async () => undefined) } as never);
  });
  let r: Renderer | null = null;
  await act(async () => {
    r = create(<SafeAreaProvider initialMetrics={METRICS}><RootNavigator /></SafeAreaProvider>);
  });
  await settle();
  const rr = r as unknown as Renderer;
  return { r: rr, text: textOf(rr.toJSON()) };
};

beforeEach(() => {
  jest.clearAllMocks();
  useSettingsStore.setState({ hydrated: true } as never);
  useAccountStore.setState({ loadAccounts } as never);
  useInstrumentsStore.setState({ load: loadInstruments } as never);
});

describe('RootNavigator — the shell follows the role', () => {
  it('a MANAGER lands in the manager area; the terminal never starts', async () => {
    const { r, text } = await mountAs({ user: { id: 'm1', email: 'manager@example.com', role: 'MANAGER' } });
    expect(text).toContain('MANAGER AREA');
    expect(text).not.toContain('TRADER TERMINAL');
    expect(startMarketData).not.toHaveBeenCalled();
    expect(loadAccounts).not.toHaveBeenCalled();
    expect(loadInstruments).not.toHaveBeenCalled();
    await act(async () => r.unmount());
  });

  it('a trader (USER) keeps the terminal, which starts its data', async () => {
    const { r, text } = await mountAs({ user: { id: 'u1', email: 'trader@example.com', role: 'USER' } });
    expect(text).toContain('TRADER TERMINAL');
    expect(text).not.toContain('MANAGER AREA');
    expect(startMarketData).toHaveBeenCalledTimes(1);
    expect(loadAccounts).toHaveBeenCalledTimes(1);
    await act(async () => r.unmount());
  });

  it('an offline launch picks the manager area from the token when /me could not answer', async () => {
    const { r, text } = await mountAs({ user: null, roleHint: 'MANAGER' });
    expect(text).toContain('MANAGER AREA');
    expect(startMarketData).not.toHaveBeenCalled();
    await act(async () => r.unmount());
  });

  it('other staff roles are left as they were (the terminal)', async () => {
    const { r, text } = await mountAs({ user: { id: 'a1', email: 'admin@example.com', role: 'ADMIN' } });
    expect(text).toContain('TRADER TERMINAL');
    await act(async () => r.unmount());
  });
});
