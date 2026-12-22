import fs from 'fs';
import path from 'path';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('@/api/watchlist.api', () => ({
  watchlistApi: {
    list: jest.fn(),
    create: jest.fn(),
    addItem: jest.fn(),
    removeItem: jest.fn(),
    reorderItems: jest.fn(),
    setLastSelected: jest.fn(() => Promise.resolve()),
  },
}));

/* eslint-disable import/first */
import { watchlistApi } from '@/api/watchlist.api';
import { adoptLocalFavourites, moveFavourite, toggleFavourite } from '@/hooks/useFavourites';
import { useSettingsStore } from '@/store/settingsStore';
import { useToastStore } from '@/store/toastStore';
import { selectFavorites, useWatchlistStore } from '@/store/watchlistStore';
import type { Watchlist } from '@/types/alerts';
/* eslint-enable import/first */

/**
 * The Quotes tab's list is the server's Favorites — the sidebar Watchlist's
 * and the web's — not a list kept on the phone.
 *
 * A small fake of backend/src/controllers/watchlistController.js stands in
 * for the server: it answers every write with the whole list, pinned first,
 * as the real one does, and can be made slow to show the writes queue.
 */

const api = watchlistApi as jest.Mocked<typeof watchlistApi>;

let server: Watchlist[] = [];
let seq = 0;
let delays: number[] = [];

const sorted = (w: Watchlist): Watchlist => {
  const items = [...w.items].sort((a, b) => Number(b.pinned) - Number(a.pinned));
  return { ...w, items, itemCount: items.length };
};
const copy = (w: Watchlist): Watchlist => JSON.parse(JSON.stringify(sorted(w))) as Watchlist;
const find = (id: string): Watchlist => {
  const w = server.find((x) => x.id === id);
  if (!w) throw new Error('no such list');
  return w;
};
const later = <T>(value: () => T): Promise<T> =>
  new Promise((resolve, reject) => {
    const ms = delays.shift() ?? 0;
    setTimeout(() => {
      try {
        resolve(value());
      } catch (e) {
        reject(e);
      }
    }, ms);
  });

const notFound = { kind: 'server', message: 'Unknown or inactive symbol: GONE', retryable: false, status: 404, code: 'UNKNOWN_SYMBOL' };
const offline = { kind: 'network', message: 'No connection', retryable: true };

beforeEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
  server = [];
  seq = 0;
  delays = [];
  useWatchlistStore.getState().reset();
  useSettingsStore.setState({ favouriteSymbols: [] });
  useToastStore.setState({ spec: null });

  api.list.mockImplementation(() => later(() => ({ watchlists: server.map(copy), lastSelectedId: null })));
  api.create.mockImplementation((style) =>
    later(() => {
      const w: Watchlist = {
        id: `w${++seq}`, name: style.name, emoji: style.emoji, color: style.color,
        items: [], itemCount: 0, isDefault: style.isDefault === true, createdAt: null,
      };
      server.push(w);
      return copy(w);
    }));
  api.addItem.mockImplementation((id, symbol) =>
    later(() => {
      if (symbol === 'GONE') throw notFound;
      const w = find(id);
      if (!w.items.some((i) => i.symbol === symbol)) w.items.push({ id: `i${++seq}`, symbol, pinned: false });
      return copy(w);
    }));
  api.removeItem.mockImplementation((id, itemId) =>
    later(() => {
      const w = find(id);
      w.items = w.items.filter((i) => i.id !== itemId);
      return copy(w);
    }));
  api.reorderItems.mockImplementation((id, ids) =>
    later(() => {
      const w = find(id);
      const at = new Map(ids.map((x, i) => [x, i]));
      w.items.sort((a, b) => (at.get(a.id) ?? 0) - (at.get(b.id) ?? 0));
      return copy(w);
    }));
});

const favSymbols = (): string[] => selectFavorites(useWatchlistStore.getState())?.items.map((i) => i.symbol) ?? [];

const seed = (symbols: string[], extra: Partial<Watchlist> = {}): void => {
  server = [{
    id: 'fav', name: 'Favorites', emoji: '⭐', color: '', isDefault: true, createdAt: null,
    items: symbols.map((s) => ({ id: `id-${s}`, symbol: s, pinned: false })), itemCount: symbols.length,
    ...extra,
  }];
};

describe('the star writes the server Favorites', () => {
  it('adds to and removes from the default list', async () => {
    seed(['EURUSD']);
    server.unshift({ id: 'other', name: 'Scalping', emoji: '', color: '', isDefault: false, createdAt: null, items: [], itemCount: 0 });

    await toggleFavourite('btcusdt');
    expect(find('fav').items.map((i) => i.symbol)).toEqual(['EURUSD', 'BTCUSDT']);
    expect(find('other').items).toEqual([]);
    expect(favSymbols()).toEqual(['EURUSD', 'BTCUSDT']);

    await toggleFavourite('EURUSD');
    expect(find('fav').items.map((i) => i.symbol)).toEqual(['BTCUSDT']);
    expect(favSymbols()).toEqual(['BTCUSDT']);
  });

  it('creates Favorites when the trader has no list, as the web does', async () => {
    await toggleFavourite('XAUUSD');
    expect(api.create).toHaveBeenCalledWith({ name: 'Favorites', emoji: '⭐', color: '', isDefault: true });
    expect(server).toHaveLength(1);
    expect(favSymbols()).toEqual(['XAUUSD']);
  });

  it('never creates a list when the lists failed to load', async () => {
    api.list.mockRejectedValueOnce(offline);
    await toggleFavourite('XAUUSD');
    expect(api.create).not.toHaveBeenCalled();
    expect(useToastStore.getState().spec).toMatchObject({ title: 'Watchlist not updated' });
  });

  it('shows the added row before the server answers', async () => {
    seed([]);
    await useWatchlistStore.getState().load();
    delays = [50];
    const pending = toggleFavourite('ETHUSDT');
    await new Promise((r) => setTimeout(r, 10));
    expect(favSymbols()).toEqual(['ETHUSDT']);
    await pending;
    expect(selectFavorites(useWatchlistStore.getState())?.items[0]?.id).not.toMatch(/^pending:/);
  });
});

describe('the editor', () => {
  it('removing several rows at once removes them all, however the answers arrive', async () => {
    seed(['A', 'B', 'C', 'D']);
    await useWatchlistStore.getState().load();
    // The first answer slow, the second fast: in flight together, the slow
    // one would land last and put B back.
    delays = [60, 0];
    await Promise.all([toggleFavourite('A'), toggleFavourite('B')]);
    expect(find('fav').items.map((i) => i.symbol)).toEqual(['C', 'D']);
    expect(favSymbols()).toEqual(['C', 'D']);
  });

  it('⌃ / ⌄ reorder on the server', async () => {
    seed(['A', 'B', 'C']);
    await useWatchlistStore.getState().load();
    await moveFavourite('C', 0);
    expect(api.reorderItems).toHaveBeenLastCalledWith('fav', ['id-C', 'id-A', 'id-B']);
    expect(find('fav').items.map((i) => i.symbol)).toEqual(['C', 'A', 'B']);
    expect(favSymbols()).toEqual(['C', 'A', 'B']);

    await moveFavourite('C', 1);
    expect(favSymbols()).toEqual(['A', 'C', 'B']);
  });

  it('a failed write puts the list back and says so', async () => {
    seed(['A', 'B']);
    await useWatchlistStore.getState().load();
    api.removeItem.mockRejectedValueOnce(offline);
    await toggleFavourite('A');
    expect(favSymbols()).toEqual(['A', 'B']);
    expect(useToastStore.getState().spec).toMatchObject({ title: 'Watchlist not updated', message: 'No connection' });
  });
});

describe('the list this phone kept before', () => {
  // In this order on purpose: it is carried over once per app run, and only
  // a failed attempt lets the next one try again.
  it('is kept on the phone when the server cannot be reached, and tried again', async () => {
    seed([]);
    useSettingsStore.setState({ favouriteSymbols: ['BTCUSDT'] });
    api.addItem.mockRejectedValueOnce(offline);
    await adoptLocalFavourites();
    expect(api.addItem).toHaveBeenCalledWith('fav', 'BTCUSDT');
    expect(find('fav').items).toEqual([]);
    expect(useSettingsStore.getState().favouriteSymbols).toEqual(['BTCUSDT']);
  });

  it('is carried into Favorites, skipping what the platform no longer lists, then let go', async () => {
    seed(['EURUSD']);
    useSettingsStore.setState({ favouriteSymbols: ['EURUSD', 'GONE', 'BTCUSDT'] });
    await adoptLocalFavourites();
    expect(find('fav').items.map((i) => i.symbol)).toEqual(['EURUSD', 'BTCUSDT']);
    expect(useSettingsStore.getState().favouriteSymbols).toEqual([]);
  });

  it('runs once: a second call does nothing', async () => {
    seed([]);
    useSettingsStore.setState({ favouriteSymbols: ['XAUUSD'] });
    await adoptLocalFavourites();
    expect(api.addItem).not.toHaveBeenCalled();
  });
});

describe('every star reads the same list', () => {
  const SRC = path.join(__dirname, '..');
  const read = (p: string): string => fs.readFileSync(path.join(SRC, p), 'utf8');

  it.each([
    'screens/quotes/QuotesScreen.tsx',
    'components/quotes/AddInstrumentSheet.tsx',
    'screens/quotes/InstrumentDetailScreen.tsx',
  ])('%s', (file) => {
    const src = read(file);
    expect(src).toContain("from '@/hooks/useFavourites'");
    expect(src).not.toContain('favouriteSymbols');
    expect(src).not.toContain('s.toggleFavourite');
  });
});
