import AsyncStorage from '@react-native-async-storage/async-storage';

import { DEFAULT_TIMEFRAME, type TimeframeId } from '@/constants/timeframes';
import type { ThemeMode } from '@/constants/theme';
import { logger } from '@/utils/logger';

/**
 * Non-sensitive local preferences.
 *
 * AsyncStorage only — nothing here would matter if it leaked. Tokens live
 * in the Keychain (`secureStorage.ts`); this file must never grow a
 * credential field.
 */
export interface Preferences {
  themeMode: ThemeMode | 'system';
  /**
   * Skips the order ticket's confirmation sheet on market orders (§15).
   *
   * It does NOT govern the BUY / SELL buttons — those place a market
   * order on a tap regardless, and reach the ticket on a long press.
   */
  quickTrade: boolean;
  defaultVolume: string;
  defaultTimeframe: TimeframeId;
  favouriteSymbols: string[];
  /** Symbols shown in Quotes, in the trader's chosen order. */
  watchlistSymbols: string[];
  lastAccountId: string | null;
  sortMode: 'manual' | 'symbol' | 'change' | 'changeDesc';
  haptics: boolean;
  confirmClose: boolean;
}

export const DEFAULT_PREFERENCES: Preferences = {
  // Dark by default. A terminal is read for hours, often in a dim room, and
  // its own surfaces should not be the brightest thing there. 'system' and
  // 'light' remain choices — this is only what someone gets before choosing.
  themeMode: 'dark',
  quickTrade: false,
  defaultVolume: '0.01',
  defaultTimeframe: DEFAULT_TIMEFRAME,
  favouriteSymbols: [],
  watchlistSymbols: [],
  lastAccountId: null,
  sortMode: 'manual',
  haptics: true,
  confirmClose: true,
};

const KEY = 'terminal.prefs.v1';

export const prefsStorage = {
  async load(): Promise<Preferences> {
    try {
      const raw = await AsyncStorage.getItem(KEY);
      if (!raw) return DEFAULT_PREFERENCES;
      const parsed = JSON.parse(raw) as Partial<Preferences>;
      // Spread over defaults so a preference added in a later release does
      // not arrive as `undefined` for existing installs.
      return { ...DEFAULT_PREFERENCES, ...parsed };
    } catch (error) {
      logger.warn('[prefs] load failed, using defaults', error);
      return DEFAULT_PREFERENCES;
    }
  },

  async save(prefs: Preferences): Promise<void> {
    try {
      await AsyncStorage.setItem(KEY, JSON.stringify(prefs));
    } catch (error) {
      logger.warn('[prefs] save failed', error);
    }
  },

  async clear(): Promise<void> {
    try {
      await AsyncStorage.removeItem(KEY);
    } catch (error) {
      logger.warn('[prefs] clear failed', error);
    }
  },
};
