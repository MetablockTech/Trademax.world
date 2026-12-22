import { useEffect } from 'react';
import { useShallow } from 'zustand/react/shallow';

import { useSettingsStore } from '@/store/settingsStore';
import { useToastStore } from '@/store/toastStore';
import { selectFavorites, useWatchlistStore } from '@/store/watchlistStore';
import { isNormalisedError } from '@/utils/errors';
import { logger } from '@/utils/logger';

/**
 * The Quotes tab's list and every ☆ in the app: the trader's Favorites on the
 * server — the list the sidebar's Watchlist and the web's ★ use.
 *
 * It used to live only on the phone (settingsStore.favouriteSymbols), so the
 * Quotes tab, the sidebar Watchlist and the web each showed a different set,
 * and a reinstall emptied it.
 *
 * ── ONE WRITE AT A TIME ──────────────────────────────────────────────
 * The editor removes several rows with one press, and every server answer is
 * the whole list: two writes in flight could land out of order and bring a
 * removed row back. So writes queue, and each looks its row up when it runs —
 * on the list as the write before it left it.
 */

let queue: Promise<void> = Promise.resolve();
const enqueue = (run: () => Promise<void>): Promise<void> => {
  const next = queue.then(run);
  queue = next.catch(() => undefined);
  return next;
};

const store = () => useWatchlistStore.getState();

const report = (error: unknown): void => {
  useToastStore.getState().show({
    tone: 'down',
    title: 'Watchlist not updated',
    message: isNormalisedError(error) ? error.message : undefined,
  });
};

/** In Favorites → out; otherwise in, at the end. */
export const toggleFavourite = (symbol: string): Promise<void> =>
  enqueue(async () => {
    const key = symbol.toUpperCase();
    const fav = await store().ensureFavorites();
    const item = fav.items.find((i) => i.symbol === key);
    if (item) await store().removeSymbol(fav.id, item.id);
    else await store().addSymbol(fav.id, key, { optimistic: true });
  }).catch(report);

/**
 * The editor's ⌃ / ⌄. The server keeps pinned rows (pinned from the sidebar
 * or the web) above the rest whatever their order, so a row cannot be moved
 * above a pinned one.
 */
export const moveFavourite = (symbol: string, toIndex: number): Promise<void> =>
  enqueue(async () => {
    const fav = selectFavorites(store());
    if (!fav) return;
    const ids = fav.items.map((i) => i.id);
    const from = fav.items.findIndex((i) => i.symbol === symbol.toUpperCase());
    const to = Math.max(0, Math.min(ids.length - 1, toIndex));
    if (from === -1 || from === to) return;
    const [moved] = ids.splice(from, 1);
    ids.splice(to, 0, moved as string);
    await store().reorderSymbols(fav.id, ids);
  }).catch(report);

/**
 * The list this phone kept before, carried into Favorites once, so nobody's
 * Quotes tab empties on the update. Kept on the phone until it lands — an
 * offline launch tries again next time. A symbol the platform no longer
 * lists cannot be added anywhere and is let go.
 */
let adopting = false;
export const adoptLocalFavourites = (): Promise<void> => {
  if (adopting) return Promise.resolve();
  adopting = true;
  return enqueue(async () => {
    const local = useSettingsStore.getState().favouriteSymbols;
    if (local.length === 0) return;
    const fav = await store().ensureFavorites();
    const missing = local.filter((s) => !fav.items.some((i) => i.symbol === s));
    for (const symbol of missing) {
      try {
        await store().addSymbol(fav.id, symbol);
      } catch (error) {
        if (!(isNormalisedError(error) && error.status === 404)) throw error;
      }
    }
    useSettingsStore.getState().setFavourites([]);
  }).catch((error: unknown) => {
    adopting = false;
    logger.warn('[favourites] could not carry the phone list to the server — will retry', error);
  });
};

const NONE: string[] = [];

/** Favorites' symbols in the server's order, loading the lists on first use. */
export const useFavourites = (): {
  symbols: string[];
  loaded: boolean;
  toggle: (symbol: string) => Promise<void>;
  move: (symbol: string, toIndex: number) => Promise<void>;
} => {
  const symbols = useWatchlistStore(useShallow((s) => selectFavorites(s)?.items.map((i) => i.symbol) ?? NONE));
  const loaded = useWatchlistStore((s) => s.loaded);

  useEffect(() => {
    if (!store().loaded) void store().load();
    void adoptLocalFavourites();
  }, []);

  return { symbols, loaded, toggle: toggleFavourite, move: moveFavourite };
};

export const useIsFavourite = (symbol: string): boolean =>
  useWatchlistStore((s) => Boolean(selectFavorites(s)?.items.some((i) => i.symbol === symbol.toUpperCase())));
