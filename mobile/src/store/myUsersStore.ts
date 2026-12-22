import { create } from 'zustand';

import { hierarchyApi, managerAccessOf } from '@/api/hierarchy.api';
import type { NormalisedError } from '@/types/api';
import type { ManagedUser, ManagerAccess } from '@/types/manager';
import { isNormalisedError, normaliseError } from '@/utils/errors';

/**
 * A manager's "My Users" list — the web admin's /my-users page
 * (admin ManagerDashboard.jsx), paged and searched by the server.
 *
 * A store rather than screen state because two screens write to it: the list
 * itself, and New client, which re-reads it once a client has been opened so
 * the manager comes back to a list that already shows them.
 *
 * What is NOT here: any client's password. Credentials are returned once and
 * live only in the screen that asked for them.
 */
interface MyUsersState {
  users: ManagedUser[];
  /** The search the list currently shows ('' = everyone). */
  query: string;
  page: number;
  pages: number;
  total: number;
  /** True once a list has been read at least once this session. */
  loaded: boolean;
  loading: boolean;
  refreshing: boolean;
  loadingMore: boolean;
  /** A failure that is not about access (network, server). */
  error: NormalisedError | null;
  /** What the server last said about this manager's right to the list. */
  access: ManagerAccess;

  /** Page 1 for `search` (else the current one). `refresh` keeps the rows up under the pull indicator. */
  load: (options?: { search?: string; refresh?: boolean }) => Promise<void>;
  /** The next page, appended. A failure keeps the rows already shown. */
  loadMore: () => Promise<void>;
  reset: () => void;
}

const EMPTY = {
  users: [] as ManagedUser[],
  query: '',
  page: 1,
  pages: 1,
  total: 0,
  loaded: false,
  loading: false,
  refreshing: false,
  loadingMore: false,
  error: null,
  access: 'granted' as ManagerAccess,
};

// A slow page-1 answer for an old search must not land on top of the new
// one's: each load takes a ticket and only the latest may write.
let ticket = 0;

export const useMyUsersStore = create<MyUsersState>((set, get) => ({
  ...EMPTY,

  async load(options = {}) {
    const query = options.search ?? get().query;
    const mine = ++ticket;
    const newSearch = query !== get().query;
    // A page being appended belongs to the list this load replaces; its
    // answer is dropped by the ticket, so its spinner goes now.
    set(
      options.refresh
        ? { refreshing: true, loadingMore: false, query }
        : // A different search clears the rows: the old ones are not results for it.
          { loading: true, loadingMore: false, query, ...(newSearch ? { users: [], total: 0, page: 1, pages: 1 } : {}) },
    );

    try {
      const res = await hierarchyApi.users({ search: query, page: 1 });
      if (mine !== ticket) return;
      set({
        users: res.items,
        page: res.page,
        pages: res.pages,
        total: res.total,
        loaded: true,
        loading: false,
        refreshing: false,
        error: null,
        access: 'granted',
      });
    } catch (e) {
      if (mine !== ticket) return;
      const error = isNormalisedError(e) ? e : normaliseError(e, 'hierarchy.users');
      const access = managerAccessOf(error);
      if (access) {
        // Not allowed any more (or not at all): what was shown goes too —
        // a list the server just refused is not one to keep on screen.
        set({ ...EMPTY, query, loaded: true, access });
        return;
      }
      // Anything else keeps the rows already shown: an outage is not an empty book.
      set({ loading: false, refreshing: false, loaded: true, error });
    }
  },

  async loadMore() {
    const s = get();
    if (s.loadingMore || s.loading || s.refreshing || s.page >= s.pages || s.access !== 'granted') return;
    const mine = ticket;
    set({ loadingMore: true });
    try {
      const res = await hierarchyApi.users({ search: s.query, page: s.page + 1 });
      if (mine !== ticket) return;
      // A client opened meanwhile shifts every page by one; never list anyone twice.
      set((prev) => {
        const seen = new Set(prev.users.map((u) => u.id));
        return {
          users: [...prev.users, ...res.items.filter((u) => !seen.has(u.id))],
          page: res.page,
          pages: res.pages,
          total: res.total,
          loadingMore: false,
        };
      });
    } catch {
      // The rows already shown stay; scrolling again retries. (A load that
      // started meanwhile has already cleared the spinner.)
      if (mine === ticket) set({ loadingMore: false });
    }
  },

  reset() {
    ticket++;
    set({ ...EMPTY });
  },
}));
