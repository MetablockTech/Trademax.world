import { useEffect, useRef } from 'react';
import { AppState, type AppStateStatus } from 'react-native';

import { useAccountStore } from '@/store/accountStore';
import { useAuthStore } from '@/store/authStore';
import { useConnectionStore } from '@/store/connectionStore';
import { useOrdersStore } from '@/store/ordersStore';
import { usePositionsStore } from '@/store/positionsStore';
import type { InvalidationEvent } from '@/types/ws';
import { logger } from '@/utils/logger';
import { debounce } from '@/utils/scheduling';
import { wsManager } from '@/websocket/WebSocketManager';

/**
 * The reconciliation loop (spec 12).
 *
 * Mounted ONCE, inside the authenticated tree. It owns the full recovery
 * sequence and is the reason no screen has to implement its own.
 *
 * The sequence on every reconnect, in order:
 *   1. the socket reopens and replays its channel subscriptions
 *   2. this hook refetches positions, orders and account figures
 *   3. each store replaces its state ONLY when its fetch succeeded
 *   4. the status label returns to live
 *
 * And on every disconnect:
 *   1. stores are marked STALE — never emptied
 *   2. the connection pill switches to RECONNECTING / OFFLINE
 *   3. the last confirmed values stay on screen with their timestamp
 *
 * The private channels carry INVALIDATION SIGNALS, not snapshots. The
 * server says "something changed"; the client asks what it is. That
 * inversion is deliberate: a payload-carrying event that gets truncated,
 * dropped or arrives out of order could be applied as a wrong position
 * size. A signal that gets dropped costs a refresh cycle at worst, and
 * the next signal or the next reconnect repairs it.
 */

/** Coalesces bursts — a fill emits order, position and wallet events at once. */
const RECONCILE_DEBOUNCE_MS = 250;

export const useReconciliation = (): void => {
  const accountId = useAccountStore((s) => s.selectedId);
  const isAuthenticated = useAuthStore((s) => s.status === 'authenticated');
  const accountIdRef = useRef<string | null>(accountId);
  accountIdRef.current = accountId;

  // ── Full reconcile ────────────────────────────────────────────────
  const reconcileRef = useRef(
    debounce(() => {
      const id = accountIdRef.current;
      if (!id) return;
      logger.info('[reconcile] fetching authoritative state');
      // Silent: the trader keeps reading the last confirmed values while
      // these are in flight, rather than watching a spinner replace them.
      void usePositionsStore.getState().fetch(id, { silent: true });
      void useOrdersStore.getState().fetch(id, { silent: true });
      void useAccountStore.getState().refreshBalance({ silent: true });
    }, RECONCILE_DEBOUNCE_MS),
  );

  // ── Connection state -> stores ────────────────────────────────────
  useEffect(() => {
    const unsubscribe = wsManager.onStateChange((state) => {
      useConnectionStore.getState().setState(state);

      if (state === 'reconnecting' || state === 'offline') {
        // Relabel only. This is the branch that must never clear state.
        usePositionsStore.getState().markStale();
        useOrdersStore.getState().markStale();
        useAccountStore.getState().markStale();
      }
    });
    return unsubscribe;
  }, []);

  // ── Reconnect -> reconcile ────────────────────────────────────────
  useEffect(() => {
    if (!isAuthenticated) return undefined;
    const unsubscribe = wsManager.onReconnect(() => {
      logger.info('[reconcile] link restored');
      reconcileRef.current();
    });
    return unsubscribe;
  }, [isAuthenticated]);

  // ── Auth failures on the socket ───────────────────────────────────
  useEffect(() => {
    const unsubscribe = wsManager.onAuthFailure((reason) => {
      if (reason === 'expired') {
        // The HTTP layer refreshes on its own 401; the socket carries its
        // token in the URL, so it has to be rebuilt to pick up a new one.
        // A no-op request triggers the refresh, then we reconnect.
        void useAccountStore
          .getState()
          .refreshBalance({ silent: true })
          .finally(() => wsManager.reconnectWithFreshToken());
        return;
      }
      useAuthStore.getState().handleSessionExpired();
    });
    return unsubscribe;
  }, []);

  // ── Private channels ──────────────────────────────────────────────
  useEffect(() => {
    if (!isAuthenticated || !accountId) return undefined;

    const onPositions = (data: unknown): void => {
      const event = data as InvalidationEvent;
      logger.debug(`[reconcile] position signal: ${event?.event ?? 'UPDATED'}`);
      reconcileRef.current();
    };

    const onOrders = (): void => {
      reconcileRef.current();
    };

    const onWallet = (): void => {
      void useAccountStore.getState().refreshBalance({ silent: true });
    };

    const releases = [
      wsManager.subscribe('user:positions', onPositions),
      wsManager.subscribe('user:orders', onOrders),
      wsManager.subscribe('user:wallet', onWallet),
    ];

    return () => {
      for (const release of releases) release();
    };
  }, [isAuthenticated, accountId]);

  // ── Foreground resume ─────────────────────────────────────────────
  useEffect(() => {
    if (!isAuthenticated) return undefined;

    const handler = (next: AppStateStatus): void => {
      if (next !== 'active') return;
      // iOS suspends sockets in the background and Android doze can kill
      // them silently. Returning to the foreground always re-verifies the
      // link and re-reads authoritative state rather than trusting
      // whatever was on screen minutes ago.
      logger.info('[reconcile] app foregrounded');
      wsManager.ensureConnected();
      reconcileRef.current();
    };

    const subscription = AppState.addEventListener('change', handler);
    return () => subscription.remove();
  }, [isAuthenticated]);

  // ── Account switch ────────────────────────────────────────────────
  useEffect(() => {
    if (!isAuthenticated || !accountId) return;
    // A different account is a different book. Hydrate from disk first so
    // something truthful is on screen, then confirm against the server.
    void usePositionsStore
      .getState()
      .hydrateFromCache(accountId)
      .finally(() => {
        void usePositionsStore.getState().fetch(accountId);
        void useOrdersStore.getState().fetch(accountId);
        void useAccountStore.getState().refreshBalance();
      });
  }, [isAuthenticated, accountId]);

  // ── Cleanup ───────────────────────────────────────────────────────
  useEffect(() => {
    const reconcile = reconcileRef.current;
    return () => reconcile.cancel();
  }, []);
};
