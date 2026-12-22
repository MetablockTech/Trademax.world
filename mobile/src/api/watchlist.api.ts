import { ENDPOINTS } from '@/constants/env';
import type { Watchlist, WatchlistItem } from '@/types/alerts';

import { del, get, patch, post } from './client';

/**
 * Named watchlists — backend routes/watchlist.js, the calls the web's
 * useWatchlists hook makes.
 *
 * Every list arrives WITH its items (pinned first, then the trader's order —
 * the server sorts them), and every item mutation answers the whole updated
 * list, so the screen never has to guess an id or an order.
 */

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Raw) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const idOf = (r: Raw): string => str(r._id) || str(r.id);

const adaptItem = (raw: unknown): WatchlistItem => {
  const r = obj(raw);
  return { id: idOf(r), symbol: str(r.symbol).toUpperCase(), pinned: r.pinned === true };
};

export const adaptWatchlist = (raw: unknown): Watchlist => {
  const r = obj(raw);
  const items = Array.isArray(r.items) ? r.items.map(adaptItem).filter((i) => i.symbol) : [];
  return {
    id: idOf(r),
    name: str(r.name) || 'Watchlist',
    emoji: str(r.emoji),
    color: str(r.color),
    items,
    itemCount: items.length,
    isDefault: r.isDefault === true,
    createdAt: str(r.createdAt) || null,
  };
};

const base = (id: string): string => `${ENDPOINTS.watchlists}/${encodeURIComponent(id)}`;

export interface ListStyle {
  name: string;
  emoji: string;
  color: string;
}

export const watchlistApi = {
  async list(): Promise<{ watchlists: Watchlist[]; lastSelectedId: string | null }> {
    const body = obj(await get<unknown>(ENDPOINTS.watchlists, {}, 'watchlist.list'));
    const lists = Array.isArray(body.watchlists) ? body.watchlists : [];
    return {
      watchlists: lists.map(adaptWatchlist).filter((w) => w.id),
      lastSelectedId: str(body.lastSelectedWatchlistId) || null,
    };
  },

  /** 409 DUPLICATE for a name already in use (case-insensitive); 40 characters at most. */
  async create(style: ListStyle & { isDefault?: boolean }): Promise<Watchlist> {
    return adaptWatchlist(await post<unknown>(ENDPOINTS.watchlists, style, {}, 'watchlist.create'));
  },

  async update(id: string, style: Partial<ListStyle>): Promise<Watchlist> {
    return adaptWatchlist(await patch<unknown>(base(id), style, {}, 'watchlist.update'));
  },

  /** 400 LAST_WATCHLIST — a trader always keeps one. */
  async remove(id: string): Promise<void> {
    await del<unknown>(base(id), {}, 'watchlist.remove');
  },

  async duplicate(id: string): Promise<Watchlist> {
    return adaptWatchlist(await post<unknown>(`${base(id)}/duplicate`, undefined, {}, 'watchlist.duplicate'));
  },

  /** "Remember the open list" — best-effort, as on the web. */
  async setLastSelected(id: string): Promise<void> {
    await patch<unknown>(`${ENDPOINTS.watchlists}/last-selected`, { watchlistId: id }, {}, 'watchlist.lastSelected');
  },

  /** 404 UNKNOWN_SYMBOL for a symbol the catalog does not list. */
  async addItem(id: string, symbol: string): Promise<Watchlist> {
    return adaptWatchlist(await post<unknown>(`${base(id)}/items`, { symbol: symbol.toUpperCase() }, {}, 'watchlist.addItem'));
  },

  async bulkAdd(id: string, symbols: string[]): Promise<Watchlist> {
    return adaptWatchlist(await post<unknown>(`${base(id)}/items/bulk`, { symbols }, {}, 'watchlist.bulkAdd'));
  },

  /** Item ids in their new order; pinned items still come back first. */
  async reorderItems(id: string, orderedItemIds: string[]): Promise<Watchlist> {
    return adaptWatchlist(
      await post<unknown>(`${base(id)}/items/reorder`, { orderedItemIds }, {}, 'watchlist.reorderItems'),
    );
  },

  async removeItem(id: string, itemId: string): Promise<Watchlist> {
    return adaptWatchlist(await del<unknown>(`${base(id)}/items/${encodeURIComponent(itemId)}`, {}, 'watchlist.removeItem'));
  },

  async pinItem(id: string, itemId: string, pinned: boolean): Promise<Watchlist> {
    return adaptWatchlist(
      await post<unknown>(`${base(id)}/items/${encodeURIComponent(itemId)}/pin`, { pinned }, {}, 'watchlist.pinItem'),
    );
  },

  /** Move or copy one symbol to another of the trader's lists; both lists come back. */
  async transferItem(
    id: string,
    itemId: string,
    targetId: string,
    mode: 'move' | 'copy',
  ): Promise<{ source: Watchlist; target: Watchlist }> {
    const body = obj(
      await post<unknown>(
        `${base(id)}/items/${encodeURIComponent(itemId)}/${mode}`,
        { targetWatchlistId: targetId },
        {},
        `watchlist.${mode}Item`,
      ),
    );
    return { source: adaptWatchlist(body.source), target: adaptWatchlist(body.target) };
  },
};
