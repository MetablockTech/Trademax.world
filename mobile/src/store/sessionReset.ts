import { clearMarketCatalog } from '@/hooks/useMarketCatalog';
import { logger } from '@/utils/logger';

import { useAccountStore } from './accountStore';
import { useAlertsStore } from './alertsStore';
import { useBrokerStore } from './brokerStore';
import { useHistoryStore } from './historyStore';
import { useInstrumentsStore } from './instrumentsStore';
import { useMyUsersStore } from './myUsersStore';
import { useOrdersStore } from './ordersStore';
import { usePositionsStore } from './positionsStore';
import { useWalletStore } from './walletStore';
import { useWatchlistStore } from './watchlistStore';

/**
 * Wipe every per-user store.
 *
 * `authStore.logout()` clears the token vault and the on-disk caches, but the
 * zustand stores live in memory and were surviving it untouched. Sign out and
 * sign in as someone else and the app showed the PREVIOUS trader's positions,
 * balances, ledger and linked brokers until each store happened to refetch —
 * and on a screen that failed to load, indefinitely.
 *
 * It matters most for the two newest: the wallet holds money and a transaction
 * history, and the broker store holds which real brokerage accounts a person
 * has linked.
 *
 * `instrumentsStore` is included even though reference data is not private:
 * the catalogue is filtered per user by entitlement, so one account's list is
 * not automatically the next one's.
 *
 * settingsStore and connectionStore are deliberately NOT reset. Theme, chart
 * preferences and the socket's own state belong to the device and the network,
 * not to whoever is signed in — clearing them would reset a trader's display
 * every time they switched accounts.
 */
export const resetSessionStores = (): void => {
  const stores = [
    ['accounts', useAccountStore],
    ['positions', usePositionsStore],
    ['orders', useOrdersStore],
    ['history', useHistoryStore],
    ['wallet', useWalletStore],
    // Which real brokerage accounts a person has linked is theirs, and it
    // must not survive into the next session.
    ['broker', useBrokerStore],
    ['instruments', useInstrumentsStore],
    // Price alerts and named watchlists are a person's own — they were
    // surviving a sign-out until the next screen happened to reload them.
    ['alerts', useAlertsStore],
    ['watchlists', useWatchlistStore],
    // A manager's client list — other people's names, emails and phones.
    ['myUsers', useMyUsersStore],
  ] as const;

  for (const [name, store] of stores) {
    try {
      store.getState().reset();
    } catch (error) {
      // One store failing must not leave the REST of the previous session on
      // screen — that is the exact outcome this function exists to prevent.
      logger.warn(`[session] could not reset ${name} store`, error);
    }
  }
  // The Markets catalog, likewise filtered per user.
  clearMarketCatalog();
};
