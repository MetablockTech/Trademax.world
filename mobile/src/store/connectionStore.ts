import { create } from 'zustand';

import { ENV } from '@/constants/env';
import type { ConnectionState } from '@/types/ws';

/**
 * Connection health, surfaced as the LIVE / RECONNECTING / OFFLINE pill.
 *
 * The distinction this store exists to preserve (spec 14): the app knows
 * the difference between "this price arrived a moment ago" and "this is
 * the last price I saw before the link died". Both are shown — a stale
 * price beats a blank field — but only one of them is labelled live.
 */
export type ConnectionBadge = 'live' | 'reconnecting' | 'offline' | 'connecting';

interface ConnectionStoreState {
  state: ConnectionState;
  /** Epoch ms of the last market data frame, for "Last updated 15:42:12". */
  lastDataAt: number;
  /** Rising count of reconnect attempts, reset on a clean connect. */
  attempts: number;
  /** True when prices come from the development mock feed. */
  simulated: boolean;

  setState: (state: ConnectionState) => void;
  noteData: (ts?: number) => void;
  setSimulated: (simulated: boolean) => void;
}

export const useConnectionStore = create<ConnectionStoreState>((set) => ({
  state: 'idle',
  lastDataAt: 0,
  attempts: 0,
  simulated: ENV.enableMockFeed,

  setState(state) {
    set((current) => ({
      state,
      attempts:
        state === 'connected'
          ? 0
          : state === 'reconnecting' || state === 'offline'
            ? current.attempts + 1
            : current.attempts,
    }));
  },

  /**
   * Called on every inbound data frame, but NOT from the render path —
   * this would otherwise be a store write at tick frequency. The socket
   * layer throttles it; see `useConnectionSync`.
   */
  noteData(ts = Date.now()) {
    set({ lastDataAt: ts });
  },

  setSimulated(simulated) {
    set({ simulated });
  },
}));

export const selectBadge = (s: ConnectionStoreState): ConnectionBadge => {
  switch (s.state) {
    case 'connected':
      return 'live';
    case 'connecting':
      return 'connecting';
    case 'reconnecting':
      return 'reconnecting';
    case 'offline':
    case 'idle':
    default:
      return 'offline';
  }
};

export const BADGE_LABEL: Record<ConnectionBadge, string> = {
  live: 'LIVE',
  connecting: 'CONNECTING',
  reconnecting: 'RECONNECTING',
  offline: 'OFFLINE',
};

export const selectLastDataAt = (s: ConnectionStoreState): number => s.lastDataAt;
export const selectIsLive = (s: ConnectionStoreState): boolean => s.state === 'connected';
