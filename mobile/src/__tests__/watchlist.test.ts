import fs from 'fs';
import path from 'path';

jest.mock('@/api/client', () => ({ get: jest.fn(), post: jest.fn(), put: jest.fn(), patch: jest.fn(), del: jest.fn() }));

/* eslint-disable import/first */
import { del, get, patch, post } from '@/api/client';
import { adaptWatchlist } from '@/api/watchlist.api';
import { useWatchlistStore } from '@/store/watchlistStore';
import type { Watchlist } from '@/types/alerts';
import {
  COLOR_CHOICES,
  EMOJI_CHOICES,
  b64decode,
  b64encode,
  encodeWatchlist,
  listNameError,
  parseImport,
  shareLink,
  splitKnown,
} from '@/utils/watchlist';
/* eslint-enable import/first */

/**
 * Watchlists — share codes, the list form and the store.
 *
 * A share code is a stored format: a code or link shared from any earlier
 * build must still import. So the encoding is pinned against a payload built
 * here — base64 of the UTF-8 JSON `{ v: 1, n, e, c, s }` — not against the
 * encoder's own output.
 */

const ROOT = path.join(__dirname, '../../..');
const read = (p: string): string => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const CTRL = read('backend/src/controllers/watchlistController.js');

/** A share code built from the format itself. */
const shareCode = (payload: { v: 1; n: string; e: string; c: string; s: string[] }): string =>
  Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');

const list = (over: Partial<Watchlist> = {}): Watchlist => ({
  id: 'w1', name: 'Scalping 🚀', emoji: '🔥', color: '#EF4444',
  items: [{ id: 'i1', symbol: 'BTCUSDT', pinned: true }, { id: 'i2', symbol: 'EURUSD', pinned: false }],
  itemCount: 2, isDefault: false, createdAt: null, ...over,
});

describe('share codes', () => {
  it('base64 of UTF-8, as btoa(unescape(encodeURIComponent(s)))', () => {
    for (const s of ['', 'a', 'ab', 'abc', 'Nifty ₹ 📈', 'Ünïcødé — 漢字 🐂🐻']) {
      expect(b64encode(s)).toBe(Buffer.from(s, 'utf8').toString('base64'));
      expect(b64decode(b64encode(s))).toBe(s);
    }
    expect(() => b64decode('not base64!')).toThrow();
  });

  it('a list encodes to the shared format, and that code imports back', () => {
    const wl = list();
    const code = shareCode({ v: 1, n: 'Scalping 🚀', e: '🔥', c: '#EF4444', s: ['BTCUSDT', 'EURUSD'] });
    expect(encodeWatchlist(wl)).toBe(code);
    expect(parseImport(code)).toEqual({ name: 'Scalping 🚀', emoji: '🔥', color: '#EF4444', symbols: ['BTCUSDT', 'EURUSD'] });
  });

  it('parses a typed list, a JSON array, an exported file and a code', () => {
    const imported = (symbols: string[]): object => ({ name: 'Imported watchlist', emoji: '', color: '', symbols });
    expect(parseImport('BTCUSDT, ethusdt\nSOLUSDT;xauusd')).toEqual(imported(['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XAUUSD']));
    expect(parseImport('["eurusd", " gbpusd "]')).toEqual(imported(['EURUSD', 'GBPUSD']));
    expect(parseImport(JSON.stringify({ type: 'tradepro-watchlist', version: 1, name: 'From file', emoji: '⭐', color: '', symbols: ['nifty'] })))
      .toEqual({ name: 'From file', emoji: '⭐', color: '', symbols: ['NIFTY'] });
    // A name past the server's 40 is cut to it.
    expect(parseImport(shareCode({ v: 1, n: 'x'.repeat(60), e: '', c: '', s: ['tcs'] })))
      .toEqual({ name: 'x'.repeat(40), emoji: '', color: '', symbols: ['TCS'] });
    expect(() => parseImport('   ')).toThrow('Nothing to import');
  });

  it('also takes the whole shared link', () => {
    const wl = list();
    const link = shareLink(wl, 'https://trade.example.com/');
    expect(link).toBe(`https://trade.example.com/watchlist?share=${encodeWatchlist(wl)}`);
    expect(parseImport(`Have a look: ${link}`).symbols).toEqual(['BTCUSDT', 'EURUSD']);
  });

  it('splits an import into what the catalog lists and what it does not, once each', () => {
    expect(splitKnown(['BTCUSDT', 'NOPE', 'BTCUSDT', 'EURUSD'], new Set(['BTCUSDT', 'EURUSD']))).toEqual({
      known: ['BTCUSDT', 'EURUSD'],
      unknown: ['NOPE'],
    });
  });

  it("offers ten marks and eight colours (the first is none), and keeps the server's name rule", () => {
    expect([...EMOJI_CHOICES]).toEqual(['⭐', '📈', '🔥', '💎', '🚀', '📊', '⚡', '🌙', '🐂', '🐻']);
    expect([...COLOR_CHOICES]).toEqual(['', '#3B82F6', '#22C55E', '#EF4444', '#F59E0B', '#A855F7', '#EC4899', '#14B8A6']);
    expect(CTRL).toContain("if (name.length > 40) throw new AppError('name too long (max 40)', 400);");
    expect(listNameError('  ')).toBe('Give the list a name.');
    expect(listNameError('x'.repeat(41))).toMatch(/40 characters/);
    expect(listNameError(' Scalping ')).toBeNull();
  });
});

describe('the watchlist store', () => {
  const mockGet = get as jest.Mock;
  const mockPost = post as jest.Mock;
  const mockPatch = patch as jest.Mock;
  const mockDel = del as jest.Mock;
  const raw = (id: string, symbols: string[], over: Record<string, unknown> = {}) => ({
    _id: id, name: id.toUpperCase(), emoji: '', color: '', items: symbols.map((s, i) => ({ _id: `${id}-${i}`, symbol: s, pinned: false })), ...over,
  });

  beforeEach(() => {
    [mockGet, mockPost, mockPatch, mockDel].forEach((m) => m.mockReset());
    mockPatch.mockResolvedValue({ ok: true });
    useWatchlistStore.getState().reset();
  });

  it('reads the lists WITH their items, and opens the one the server remembers', async () => {
    expect(CTRL).toContain('lastSelectedWatchlistId: user?.lastSelectedWatchlistId || null');
    mockGet.mockResolvedValue({ watchlists: [raw('a', ['EURUSD'], { isDefault: true }), raw('b', ['btcusdt', 'ETHUSDT'])], lastSelectedWatchlistId: 'b' });
    await useWatchlistStore.getState().load();
    const s = useWatchlistStore.getState();
    expect(s.activeId).toBe('b');
    expect(s.watchlists[1]!.items.map((i) => i.symbol)).toEqual(['BTCUSDT', 'ETHUSDT']);
    expect(s.watchlists[1]!.itemCount).toBe(2);
  });

  it('a list the server no longer has falls back to Favorites', async () => {
    mockGet.mockResolvedValue({ watchlists: [raw('a', []), raw('fav', [], { isDefault: true })], lastSelectedWatchlistId: 'gone' });
    await useWatchlistStore.getState().load();
    expect(useWatchlistStore.getState().activeId).toBe('fav');
  });

  it('removing is optimistic and rolls back when the server refuses', async () => {
    mockGet.mockResolvedValue({ watchlists: [raw('a', ['EURUSD', 'GBPUSD'])], lastSelectedWatchlistId: null });
    await useWatchlistStore.getState().load();
    let release: (v: unknown) => void = () => undefined;
    mockDel.mockReturnValue(new Promise((_, rej) => { release = rej; }));
    const p = useWatchlistStore.getState().removeSymbol('a', 'a-0');
    // Gone at once…
    expect(useWatchlistStore.getState().watchlists[0]!.items.map((i) => i.symbol)).toEqual(['GBPUSD']);
    release({ kind: 'http', status: 500, message: 'Server error', retryable: true });
    await expect(p).rejects.toMatchObject({ message: 'Server error' });
    // …and back when it failed.
    expect(useWatchlistStore.getState().watchlists[0]!.items.map((i) => i.symbol)).toEqual(['EURUSD', 'GBPUSD']);
  });

  it("every write takes the server's whole list back — its ids, its order", async () => {
    mockGet.mockResolvedValue({ watchlists: [raw('a', ['EURUSD'])], lastSelectedWatchlistId: null });
    await useWatchlistStore.getState().load();
    mockPost.mockResolvedValue(raw('a', ['XAUUSD', 'EURUSD']));
    await useWatchlistStore.getState().addSymbol('a', 'xauusd');
    expect(mockPost).toHaveBeenCalledWith('/api/watchlists/a/items', { symbol: 'XAUUSD' }, {}, 'watchlist.addItem');
    expect(useWatchlistStore.getState().watchlists[0]!.items.map((i) => i.id)).toEqual(['a-0', 'a-1']);
  });

  it('deleting the open list opens the next, and a refused delete restores both', async () => {
    expect(CTRL).toContain("throw new AppError('At least one watchlist must exist', 400, 'LAST_WATCHLIST');");
    mockGet.mockResolvedValue({ watchlists: [raw('a', []), raw('b', [])], lastSelectedWatchlistId: 'a' });
    await useWatchlistStore.getState().load();
    mockDel.mockRejectedValue({ kind: 'http', status: 400, code: 'LAST_WATCHLIST', message: 'At least one watchlist must exist', retryable: false });
    await expect(useWatchlistStore.getState().deleteList('a')).rejects.toMatchObject({ code: 'LAST_WATCHLIST' });
    expect(useWatchlistStore.getState().watchlists.map((w) => w.id)).toEqual(['a', 'b']);
    expect(useWatchlistStore.getState().activeId).toBe('a');
    mockDel.mockResolvedValue({ ok: true });
    await useWatchlistStore.getState().deleteList('a');
    expect(useWatchlistStore.getState().activeId).toBe('b');
  });

  it('move and copy replace both lists with what the server answered', async () => {
    mockGet.mockResolvedValue({ watchlists: [raw('a', ['EURUSD']), raw('b', [])], lastSelectedWatchlistId: null });
    await useWatchlistStore.getState().load();
    mockPost.mockResolvedValue({ source: raw('a', []), target: raw('b', ['EURUSD']) });
    await useWatchlistStore.getState().transferSymbol('a', 'a-0', 'b', 'move');
    expect(mockPost).toHaveBeenCalledWith('/api/watchlists/a/items/a-0/move', { targetWatchlistId: 'b' }, {}, 'watchlist.moveItem');
    expect(useWatchlistStore.getState().watchlists.map((w) => w.itemCount)).toEqual([0, 1]);
  });

  it('an item with no symbol is dropped; a missing name reads as Watchlist', () => {
    expect(adaptWatchlist({ _id: 'x', items: [{ _id: 'i', symbol: '' }, { _id: 'j', symbol: 'tcs', pinned: true }] })).toMatchObject({
      name: 'Watchlist',
      items: [{ id: 'j', symbol: 'TCS', pinned: true }],
      itemCount: 1,
    });
  });
});
