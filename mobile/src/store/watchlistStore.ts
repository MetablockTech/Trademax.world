import { create } from 'zustand';

import { watchlistApi, type ListStyle } from '@/api/watchlist.api';
import type { NormalisedError } from '@/types/api';
import type { Watchlist } from '@/types/alerts';
import { isNormalisedError, normaliseError } from '@/utils/errors';

/**
 * Named watchlists — the web's useWatchlists hook, as a store.
 *
 * Every write the server answers with the whole updated list, and that list
 * replaces the cached one: the server owns item ids, the pinned-first order
 * and de-duplication, so the app never has to recompute them.
 *
 * Removing and pinning are optimistic and roll back on failure, as on the
 * web — a row that waits a round-trip to disappear reads as a missed tap.
 * Everything else waits for the server. Every write REJECTS with a
 * NormalisedError so the sheet that called it can stay open and say why.
 */

interface WatchlistState {
  watchlists: Watchlist[];
  activeId: string | null;
  loaded: boolean;
  loading: boolean;
  refreshing: boolean;
  error: NormalisedError | null;

  load: (options?: { refresh?: boolean }) => Promise<void>;
  setActive: (id: string) => void;
  createList: (style: ListStyle) => Promise<Watchlist>;
  updateList: (id: string, style: Partial<ListStyle>) => Promise<void>;
  deleteList: (id: string) => Promise<void>;
  duplicateList: (id: string) => Promise<void>;
  /** `optimistic`: the row shows at once, as a star tap expects; rolled back on failure. */
  addSymbol: (listId: string, symbol: string, options?: { optimistic?: boolean }) => Promise<void>;
  removeSymbol: (listId: string, itemId: string) => Promise<void>;
  pinSymbol: (listId: string, itemId: string, pinned: boolean) => Promise<void>;
  reorderSymbols: (listId: string, orderedItemIds: string[]) => Promise<void>;
  /** Favorites — the list every star writes to — created when the trader has none. */
  ensureFavorites: () => Promise<Watchlist>;
  transferSymbol: (listId: string, itemId: string, targetId: string, mode: 'move' | 'copy') => Promise<void>;
  importList: (list: ListStyle & { symbols: string[] }) => Promise<Watchlist>;
  reset: () => void;
}

const fail = (error: unknown, context: string): NormalisedError =>
  isNormalisedError(error) ? error : normaliseError(error, context);

/** Replace one list by id (append when new), keeping the order. */
export const upsertList = (lists: readonly Watchlist[], next: Watchlist): Watchlist[] => {
  const i = lists.findIndex((w) => w.id === next.id);
  if (i === -1) return [...lists, next];
  const out = [...lists];
  out[i] = next;
  return out;
};

const INITIAL = {
  watchlists: [] as Watchlist[],
  activeId: null as string | null,
  loaded: false,
  loading: false,
  refreshing: false,
  error: null as NormalisedError | null,
};

export const useWatchlistStore = create<WatchlistState>((set, get) => {
  /** Point the server's "last opened" at a list — best-effort, never surfaced. */
  const remember = (id: string): void => {
    void watchlistApi.setLastSelected(id).catch(() => undefined);
  };

  /** Apply a local change, run the call, and restore the lists if it fails. */
  const optimistic = async (apply: (lists: Watchlist[]) => Watchlist[], call: () => Promise<Watchlist>, context: string): Promise<void> => {
    const before = get().watchlists;
    set({ watchlists: apply(before) });
    try {
      const updated = await call();
      set((s) => ({ watchlists: upsertList(s.watchlists, updated) }));
    } catch (error) {
      set({ watchlists: before });
      throw fail(error, context);
    }
  };

  return {
    ...INITIAL,

    async load(options = {}) {
      set(options.refresh ? { refreshing: true } : { loading: !get().loaded });
      try {
        const { watchlists, lastSelectedId } = await watchlistApi.list();
        const current = get().activeId;
        const activeId =
          (current && watchlists.some((w) => w.id === current) && current)
          || (lastSelectedId && watchlists.some((w) => w.id === lastSelectedId) && lastSelectedId)
          || (watchlists.find((w) => w.isDefault) ?? watchlists[0])?.id
          || null;
        set({ watchlists, activeId, loaded: true, loading: false, refreshing: false, error: null });
      } catch (error) {
        // Lists already on screen stay; the banner says the refresh failed.
        set({ loading: false, refreshing: false, error: fail(error, 'watchlist.list') });
      }
    },

    setActive(id) {
      if (id === get().activeId) return;
      set({ activeId: id });
      remember(id);
    },

    async createList(style) {
      try {
        const created = await watchlistApi.create(style);
        set((s) => ({ watchlists: upsertList(s.watchlists, created), activeId: created.id }));
        remember(created.id);
        return created;
      } catch (error) {
        throw fail(error, 'watchlist.create');
      }
    },

    async updateList(id, style) {
      try {
        const updated = await watchlistApi.update(id, style);
        set((s) => ({ watchlists: upsertList(s.watchlists, updated) }));
      } catch (error) {
        throw fail(error, 'watchlist.update');
      }
    },

    async deleteList(id) {
      const before = get();
      const remaining = before.watchlists.filter((w) => w.id !== id);
      const activeId = before.activeId === id ? remaining[0]?.id ?? null : before.activeId;
      set({ watchlists: remaining, activeId });
      try {
        await watchlistApi.remove(id);
        if (activeId && activeId !== before.activeId) remember(activeId);
      } catch (error) {
        set({ watchlists: before.watchlists, activeId: before.activeId });
        throw fail(error, 'watchlist.remove');
      }
    },

    async duplicateList(id) {
      try {
        const copy = await watchlistApi.duplicate(id);
        set((s) => ({ watchlists: upsertList(s.watchlists, copy), activeId: copy.id }));
        remember(copy.id);
      } catch (error) {
        throw fail(error, 'watchlist.duplicate');
      }
    },

    async addSymbol(listId, symbol, options = {}) {
      if (options.optimistic) {
        const key = symbol.toUpperCase();
        return optimistic(
          (lists) =>
            lists.map((w) =>
              w.id === listId && !w.items.some((i) => i.symbol === key)
                ? {
                    ...w,
                    // A placeholder id until the server's list replaces it.
                    items: [...w.items, { id: `pending:${key}`, symbol: key, pinned: false }],
                    itemCount: w.itemCount + 1,
                  }
                : w,
            ),
          () => watchlistApi.addItem(listId, key),
          'watchlist.addItem',
        );
      }
      try {
        const updated = await watchlistApi.addItem(listId, symbol);
        set((s) => ({ watchlists: upsertList(s.watchlists, updated) }));
      } catch (error) {
        throw fail(error, 'watchlist.addItem');
      }
    },

    removeSymbol(listId, itemId) {
      return optimistic(
        (lists) =>
          lists.map((w) =>
            w.id === listId
              ? { ...w, items: w.items.filter((i) => i.id !== itemId), itemCount: Math.max(0, w.itemCount - 1) }
              : w,
          ),
        () => watchlistApi.removeItem(listId, itemId),
        'watchlist.removeItem',
      );
    },

    pinSymbol(listId, itemId, pinned) {
      return optimistic(
        (lists) =>
          lists.map((w) =>
            w.id === listId ? { ...w, items: w.items.map((i) => (i.id === itemId ? { ...i, pinned } : i)) } : w,
          ),
        () => watchlistApi.pinItem(listId, itemId, pinned),
        'watchlist.pinItem',
      );
    },

    reorderSymbols(listId, orderedItemIds) {
      return optimistic(
        (lists) =>
          lists.map((w) => {
            if (w.id !== listId) return w;
            const at = new Map(orderedItemIds.map((id, i) => [id, i]));
            const items = [...w.items].sort(
              (a, b) => (at.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (at.get(b.id) ?? Number.MAX_SAFE_INTEGER),
            );
            return { ...w, items };
          }),
        () => watchlistApi.reorderItems(listId, orderedItemIds),
        'watchlist.reorderItems',
      );
    },

    async ensureFavorites() {
      if (!get().loaded) await get().load();
      // Lists that failed to load are not lists that do not exist: creating
      // one now could shadow the trader's real Favorites.
      if (!get().loaded) throw get().error ?? fail(new Error('Watchlists not loaded'), 'watchlist.list');
      const existing = selectFavorites(get());
      if (existing) return existing;
      // None yet: create the default Favorites list.
      try {
        const created = await watchlistApi.create({ name: 'Favorites', emoji: '⭐', color: '', isDefault: true });
        set((s) => ({ watchlists: upsertList(s.watchlists, created), activeId: s.activeId ?? created.id }));
        return created;
      } catch (error) {
        throw fail(error, 'watchlist.create');
      }
    },

    async transferSymbol(listId, itemId, targetId, mode) {
      try {
        const { source, target } = await watchlistApi.transferItem(listId, itemId, targetId, mode);
        set((s) => ({ watchlists: upsertList(upsertList(s.watchlists, source), target) }));
      } catch (error) {
        throw fail(error, `watchlist.${mode}Item`);
      }
    },

    async importList({ symbols, ...style }) {
      const created = await get().createList(style);
      if (!symbols.length) return created;
      try {
        const filled = await watchlistApi.bulkAdd(created.id, symbols);
        set((s) => ({ watchlists: upsertList(s.watchlists, filled) }));
        return filled;
      } catch (error) {
        // The list exists (empty) — say so rather than pretend nothing happened.
        throw fail(error, 'watchlist.bulkAdd');
      }
    },

    reset() {
      set({ ...INITIAL });
    },
  };
});

export const selectActiveList = (s: WatchlistState): Watchlist | null =>
  s.watchlists.find((w) => w.id === s.activeId) ?? null;

/**
 * Favorites: the default list, else the first — the web's `favoritesList`.
 * Every star in the app, and the Quotes tab, read and write this one list.
 */
export const selectFavorites = (s: Pick<WatchlistState, 'watchlists'>): Watchlist | null =>
  s.watchlists.find((w) => w.isDefault) ?? s.watchlists[0] ?? null;
