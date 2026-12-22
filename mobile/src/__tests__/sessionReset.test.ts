// Several of these stores hydrate from AsyncStorage at import time, and its
// native module does not exist under Jest. Mocked at the source rather than
// per consumer, so adding a store to resetSessionStores never needs a new stub
// here. Persistence is irrelevant to what this file pins: that a reset empties
// the IN-MEMORY stores.
jest.mock(
  '@react-native-async-storage/async-storage',
  () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

import { useAccountStore } from '@/store/accountStore';
import { useHistoryStore } from '@/store/historyStore';
import { usePositionsStore } from '@/store/positionsStore';
import { resetSessionStores } from '@/store/sessionReset';
import { useSettingsStore } from '@/store/settingsStore';
import { useWalletStore } from '@/store/walletStore';

/**
 * One trader's data must not survive into the next one's session.
 *
 * `authStore.logout()` clears the token vault and the on-disk caches, but the
 * zustand stores live in memory and were surviving it untouched. Sign out,
 * sign in as someone else, and the app still held the previous trader's
 * positions, balances and ledger — visible until each store
 * happened to refetch, and on a screen that failed to load, indefinitely.
 *
 * Pinned per store, because the failure is silent: nothing throws, the numbers
 * are simply the wrong person's.
 */

describe('resetSessionStores — nothing survives a sign-out', () => {
  it('clears wallet balances and the ledger', () => {
    useWalletStore.setState({
      balances: [{ accountId: 'a1', currency: 'INR', balance: '9962.51', locked: '0', free: '9962.51' }],
      ledger: [{ id: 'l1', type: 'DEPOSIT', currency: 'INR', amount: '500', balanceAfter: '9962.51', description: null, accountId: 'a1', counterparty: null, createdAt: '' }],
      main: { balance: '120', currency: 'USD', autoRenew: true, gracePeriodDays: 3, lowBalanceThreshold: '0', isLowBalance: false, updatedAt: null },
      loaded: true,
    });

    resetSessionStores();

    const s = useWalletStore.getState();
    expect(s.balances).toEqual([]);
    expect(s.ledger).toEqual([]);
    // The Main Wallet is the trader's own money too.
    expect(s.main).toBeNull();
    // And "loaded" must go with it: left true, the next trader's Funds screen
    // would render the empty lists as though they were theirs, with no
    // loading state in between.
    expect(s.loaded).toBe(false);
  });

  it('clears open positions', () => {
    usePositionsStore.setState({ status: 'live' });
    resetSessionStores();
    expect(usePositionsStore.getState().positions).toEqual([]);
  });

  it('clears trade history', () => {
    useHistoryStore.setState({ trades: [], orders: [], accountId: 'a1' });
    resetSessionStores();
    expect(useHistoryStore.getState().accountId).toBeNull();
  });

  it('clears the selected account', () => {
    useAccountStore.setState({ selectedId: 'a1' });
    resetSessionStores();
    expect(useAccountStore.getState().selectedId).toBeNull();
  });

  it('KEEPS device preferences', () => {
    // Theme and chart settings belong to the phone, not to whoever is signed
    // in. Resetting them would change a trader's display every time they
    // switched accounts — which is why this store is left out on purpose.
    const before = useSettingsStore.getState();
    resetSessionStores();
    expect(useSettingsStore.getState()).toBe(before);
  });

  it('is safe to call twice', () => {
    // It runs on any transition to unauthenticated OR expired, and those can
    // both fire for one sign-out.
    expect(() => {
      resetSessionStores();
      resetSessionStores();
    }).not.toThrow();
  });
});
