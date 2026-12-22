import { create } from 'zustand';

import type { ThemeMode } from '@/constants/theme';
import type { TimeframeId } from '@/constants/timeframes';
import { DEFAULT_PREFERENCES, prefsStorage, type Preferences } from '@/services/prefs';

/**
 * User preferences, mirrored in memory and written through to disk.
 *
 * Every setter persists asynchronously and does not await — a toggle must
 * feel instant, and a failed write is a cosmetic loss, not a correctness
 * one.
 */
interface SettingsState extends Preferences {
  hydrated: boolean;

  hydrate: () => Promise<void>;
  setThemeMode: (mode: ThemeMode | 'system') => void;
  setQuickTrade: (enabled: boolean) => void;
  setDefaultVolume: (volume: string) => void;
  setDefaultTimeframe: (timeframe: TimeframeId) => void;
  toggleFavourite: (symbol: string) => void;
  /** Replaces the shortlist wholesale — the ORDER is the manual sort order. */
  setFavourites: (symbols: string[]) => void;
  /** Moves one favourite to a new position, for the watchlist editor. */
  moveFavourite: (symbol: string, toIndex: number) => void;
  setWatchlist: (symbols: string[]) => void;
  addToWatchlist: (symbol: string) => void;
  removeFromWatchlist: (symbol: string) => void;
  setSortMode: (mode: Preferences['sortMode']) => void;
  setLastAccountId: (accountId: string | null) => void;
  setHaptics: (enabled: boolean) => void;
  setConfirmClose: (enabled: boolean) => void;
}

const persist = (state: SettingsState): void => {
  const {
    themeMode,
    quickTrade,
    defaultVolume,
    defaultTimeframe,
    favouriteSymbols,
    watchlistSymbols,
    lastAccountId,
    sortMode,
    haptics,
    confirmClose,
  } = state;
  void prefsStorage.save({
    themeMode,
    quickTrade,
    defaultVolume,
    defaultTimeframe,
    favouriteSymbols,
    watchlistSymbols,
    lastAccountId,
    sortMode,
    haptics,
    confirmClose,
  });
};

export const useSettingsStore = create<SettingsState>((set, get) => ({
  ...DEFAULT_PREFERENCES,
  hydrated: false,

  async hydrate() {
    const prefs = await prefsStorage.load();
    set({ ...prefs, hydrated: true });
  },

  setThemeMode(themeMode) {
    set({ themeMode });
    persist(get());
  },

  /**
   * Quick Trade removes the confirmation step on market orders (spec 15).
   * Off by default and never enabled implicitly — skipping confirmation is
   * the trader's decision to make, once, in Settings.
   */
  setQuickTrade(quickTrade) {
    set({ quickTrade });
    persist(get());
  },

  setDefaultVolume(defaultVolume) {
    set({ defaultVolume });
    persist(get());
  },

  setDefaultTimeframe(defaultTimeframe) {
    set({ defaultTimeframe });
    persist(get());
  },

  toggleFavourite(symbol) {
    const key = symbol.toUpperCase();
    const current = get().favouriteSymbols;
    const favouriteSymbols = current.includes(key)
      ? current.filter((s) => s !== key)
      : [...current, key];
    set({ favouriteSymbols });
    persist(get());
  },

  setFavourites(symbols) {
    // Deduplicated on the way in: the editor reorders by index, and a list with
    // the same symbol twice would make one of them unreachable.
    const favouriteSymbols = [...new Set(symbols.map((x) => x.toUpperCase()))];
    set({ favouriteSymbols });
    persist(get());
  },

  moveFavourite(symbol, toIndex) {
    const key = symbol.toUpperCase();
    const current = get().favouriteSymbols;
    const from = current.indexOf(key);
    // Not a favourite, or already there: a no-op rather than a reshuffle. The
    // editor's end-of-list arrows call this on every press.
    if (from === -1) return;
    const to = Math.max(0, Math.min(current.length - 1, toIndex));
    if (to === from) return;

    const favouriteSymbols = [...current];
    const [moved] = favouriteSymbols.splice(from, 1);
    favouriteSymbols.splice(to, 0, moved as string);
    set({ favouriteSymbols });
    persist(get());
  },

  setWatchlist(watchlistSymbols) {
    set({ watchlistSymbols: watchlistSymbols.map((s) => s.toUpperCase()) });
    persist(get());
  },

  addToWatchlist(symbol) {
    const key = symbol.toUpperCase();
    const current = get().watchlistSymbols;
    if (current.includes(key)) return;
    set({ watchlistSymbols: [...current, key] });
    persist(get());
  },

  removeFromWatchlist(symbol) {
    const key = symbol.toUpperCase();
    set({ watchlistSymbols: get().watchlistSymbols.filter((s) => s !== key) });
    persist(get());
  },

  setSortMode(sortMode) {
    set({ sortMode });
    persist(get());
  },

  setLastAccountId(lastAccountId) {
    set({ lastAccountId });
    persist(get());
  },

  setHaptics(haptics) {
    set({ haptics });
    persist(get());
  },

  setConfirmClose(confirmClose) {
    set({ confirmClose });
    persist(get());
  },
}));

export const selectThemeMode = (s: SettingsState): ThemeMode | 'system' => s.themeMode;
export const selectQuickTrade = (s: SettingsState): boolean => s.quickTrade;
export const selectWatchlist = (s: SettingsState): string[] => s.watchlistSymbols;
export const selectFavourites = (s: SettingsState): string[] => s.favouriteSymbols;
export const selectIsFavourite =
  (symbol: string) =>
  (s: SettingsState): boolean =>
    s.favouriteSymbols.includes(symbol.toUpperCase());
