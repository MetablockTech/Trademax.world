import { create } from 'zustand';

import { instrumentsApi, type InstrumentWithQuote } from '@/api/instruments.api';
import type { InstrumentCategory } from '@/constants/trading';
import type { NormalisedError } from '@/types/api';
import type { Instrument } from '@/types/market';
import { seedQuotes } from '@/websocket/marketData';
import { isNormalisedError, normaliseError } from '@/utils/errors';

/**
 * The instrument catalogue and the trader's watchlist.
 *
 * Instruments are slow-moving reference data — symbol, name, precision,
 * lot size, trading flags. They are kept ENTIRELY SEPARATE from quotes,
 * which change many times a second and live in the quote book.
 *
 * That split is what lets a tick update a price without touching this
 * store, and therefore without re-rendering a list of 200 rows.
 */
interface InstrumentsState {
  /** symbol -> instrument. */
  bySymbol: Record<string, Instrument>;
  /** Watchlist order, as shown in Quotes. */
  symbols: string[];
  loading: boolean;
  refreshing: boolean;
  error: NormalisedError | null;
  category: InstrumentCategory | 'ALL';

  searchQuery: string;
  searchResults: Instrument[];
  searching: boolean;

  load: (options?: { refresh?: boolean }) => Promise<void>;
  loadInstrument: (symbol: string) => Promise<Instrument | null>;
  setCategory: (category: InstrumentCategory | 'ALL') => void;
  search: (query: string, signal?: AbortSignal) => Promise<void>;
  clearSearch: () => void;
  addSymbol: (symbol: string) => void;
  removeSymbol: (symbol: string) => void;
  reorder: (symbols: string[]) => void;
  reset: () => void;
}

const indexRows = (
  rows: InstrumentWithQuote[],
): { bySymbol: Record<string, Instrument>; symbols: string[] } => {
  const bySymbol: Record<string, Instrument> = {};
  const symbols: string[] = [];
  for (const row of rows) {
    bySymbol[row.instrument.symbol] = row.instrument;
    symbols.push(row.instrument.symbol);
  }
  return { bySymbol, symbols };
};

export const useInstrumentsStore = create<InstrumentsState>((set, get) => ({
  bySymbol: {},
  symbols: [],
  loading: false,
  refreshing: false,
  error: null,
  category: 'ALL',
  searchQuery: '',
  searchResults: [],
  searching: false,

  async load(options = {}) {
    set(options.refresh ? { refreshing: true } : { loading: get().symbols.length === 0 });
    try {
      const rows = await instrumentsApi.watchlist();
      const { bySymbol, symbols } = indexRows(rows);

      // Prime the quote book so rows paint with a price immediately rather
      // than showing dashes until the first tick arrives.
      seedQuotes(rows.map((r) => r.quote));

      set({
        bySymbol: { ...get().bySymbol, ...bySymbol },
        symbols,
        loading: false,
        refreshing: false,
        error: null,
      });
    } catch (error) {
      const normalised = isNormalisedError(error)
        ? error
        : normaliseError(error, 'instruments.load');
      // Catalogue rows already on screen stay put — the same reasoning as
      // positions, on lower stakes.
      set({ loading: false, refreshing: false, error: normalised });
    }
  },

  async loadInstrument(symbol) {
    const key = symbol.toUpperCase();
    const existing = get().bySymbol[key];
    if (existing) return existing;
    try {
      const row = await instrumentsApi.getOne(key);
      if (row.quote) seedQuotes([row.quote]);
      set((state) => ({ bySymbol: { ...state.bySymbol, [key]: row.instrument } }));
      return row.instrument;
    } catch {
      return null;
    }
  },

  setCategory(category) {
    set({ category });
  },

  async search(query, signal) {
    const trimmed = query.trim();
    set({ searchQuery: query });

    if (trimmed.length < 2) {
      set({ searchResults: [], searching: false });
      return;
    }

    set({ searching: true });
    try {
      const rows = await instrumentsApi.search(trimmed, signal);
      seedQuotes(rows.map((r) => r.quote));
      set((state) => ({
        searchResults: rows.map((r) => r.instrument),
        searching: false,
        bySymbol: {
          ...state.bySymbol,
          ...Object.fromEntries(rows.map((r) => [r.instrument.symbol, r.instrument])),
        },
      }));
    } catch (error) {
      // A superseded search being cancelled is normal, not a failure.
      const normalised = isNormalisedError(error)
        ? error
        : normaliseError(error, 'instruments.search');
      if (normalised.kind === 'cancelled') return;
      set({ searching: false, searchResults: [] });
    }
  },

  clearSearch() {
    set({ searchQuery: '', searchResults: [], searching: false });
  },

  addSymbol(symbol) {
    const key = symbol.toUpperCase();
    if (get().symbols.includes(key)) return;
    set((state) => ({ symbols: [...state.symbols, key] }));
  },

  removeSymbol(symbol) {
    const key = symbol.toUpperCase();
    set((state) => ({ symbols: state.symbols.filter((s) => s !== key) }));
  },

  reorder(symbols) {
    set({ symbols });
  },

  reset() {
    set({
      bySymbol: {},
      symbols: [],
      loading: false,
      refreshing: false,
      error: null,
      searchQuery: '',
      searchResults: [],
      searching: false,
    });
  },
}));

// ── Selectors ────────────────────────────────────────────────────────

export const selectSymbols = (s: InstrumentsState): string[] => s.symbols;

export const selectInstrument =
  (symbol: string) =>
  (s: InstrumentsState): Instrument | undefined =>
    s.bySymbol[symbol.toUpperCase()];

/**
 * Visible symbols after the category filter.
 *
 * Returns a new array, so consumers must use it with a shallow comparator
 * or read it in a component that renders the list anyway.
 */
/**
 * DERIVED — wrap in useShallow at the call site.
 *
 * Both of these build a new array, and zustand v5 compares snapshots by
 * identity with no equalityFn available. Passing one straight to useStore()
 * makes React re-read the snapshot after every render, find a different array
 * and render again, until it aborts with "Maximum update depth exceeded" —
 * the screen never paints at all. That is not theoretical: it is exactly what
 * selectWorkingOrders did to TradeScreen.
 */
export const selectVisibleSymbols = (s: InstrumentsState): string[] => {
  if (s.category === 'ALL') return s.symbols;
  return s.symbols.filter((sym) => s.bySymbol[sym]?.category === s.category);
};

/** DERIVED — wrap in useShallow. */
export const selectCategories = (s: InstrumentsState): InstrumentCategory[] => {
  const seen = new Set<InstrumentCategory>();
  for (const symbol of s.symbols) {
    const instrument = s.bySymbol[symbol];
    if (instrument) seen.add(instrument.category);
  }
  return Array.from(seen);
};
