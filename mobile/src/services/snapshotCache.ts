import AsyncStorage from '@react-native-async-storage/async-storage';

import type { AccountBalance, Order, Position } from '@/types/trading';
import { logger } from '@/utils/logger';

/**
 * Last-confirmed trading state, persisted across launches.
 *
 * This is the on-disk half of the position-preservation guarantee (§12).
 * When the app is killed mid-session and relaunched on a dead network,
 * the trader still sees the positions that were open when we last heard
 * from the server, stamped with when that was — instead of an empty list
 * that reads as "you are flat".
 *
 * NOTHING here is ever treated as authoritative. It is seed state for the
 * UI, replaced wholesale the moment a real fetch succeeds.
 */
export interface TradingSnapshot {
  accountId: string;
  positions: Position[];
  orders: Order[];
  balance: AccountBalance | null;
  /** Epoch ms when the SERVER confirmed this state. */
  confirmedAt: number;
}

const keyFor = (accountId: string): string => `terminal.snapshot.v1.${accountId}`;

export const snapshotCache = {
  async save(snapshot: TradingSnapshot): Promise<void> {
    try {
      await AsyncStorage.setItem(keyFor(snapshot.accountId), JSON.stringify(snapshot));
    } catch (error) {
      logger.warn('[snapshotCache] save failed', error);
    }
  },

  async load(accountId: string): Promise<TradingSnapshot | null> {
    try {
      const raw = await AsyncStorage.getItem(keyFor(accountId));
      if (!raw) return null;
      const parsed = JSON.parse(raw) as TradingSnapshot;
      if (!parsed || typeof parsed.confirmedAt !== 'number') return null;
      if (!Array.isArray(parsed.positions) || !Array.isArray(parsed.orders)) return null;
      return parsed;
    } catch (error) {
      logger.warn('[snapshotCache] load failed', error);
      return null;
    }
  },

  /**
   * Called on sign-out. Leaving one trader's positions on disk for the
   * next person to sign in on the same device would be both a privacy
   * leak and a correctness bug.
   */
  async clear(accountId?: string): Promise<void> {
    try {
      if (accountId) {
        await AsyncStorage.removeItem(keyFor(accountId));
        return;
      }
      const keys = await AsyncStorage.getAllKeys();
      const ours = keys.filter((k) => k.startsWith('terminal.snapshot.'));
      if (ours.length > 0) await AsyncStorage.multiRemove(ours);
    } catch (error) {
      logger.warn('[snapshotCache] clear failed', error);
    }
  },
};
