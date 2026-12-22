import { ENV } from '@/constants/env';
import type { Quote, TickDirection } from '@/types/market';
import type { TickerEvent } from '@/types/ws';
import { toNumberOrNull } from '@/utils/decimal';

/**
 * The live quote book — deliberately OUTSIDE React (spec 19).
 *
 * Ticks arrive faster than React can usefully reconcile. Holding them in
 * component state, or in a store whose every update notifies every
 * subscriber, means one EURUSD tick re-renders a screen full of unrelated
 * rows. At a few hundred ticks a second across a watchlist, that is the
 * whole frame budget.
 *
 * So quotes live in a plain Map with PER-SYMBOL listener sets:
 *
 *   - a tick marks only its own symbol dirty
 *   - the flush loop notifies only the listeners of symbols that changed
 *   - each `QuoteRow` subscribes to exactly one symbol via
 *     `useSyncExternalStore`, so a GBPUSD tick cannot re-render the
 *     EURUSD row, let alone the list
 *
 * The result: cost scales with the number of VISIBLE CHANGED rows, not
 * with the size of the watchlist or the tick rate.
 */

type QuoteListener = () => void;

/** Coalesces bursts: several ticks within a flush window paint once. */
class QuoteBook {
  /**
   * PUBLISHED quotes — the only thing `getQuote` reads.
   *
   * Kept separate from `pending` because `useSyncExternalStore` requires that
   * a snapshot change only ever accompanies a notification. Writing ticks
   * straight in here broke that: React re-reads the snapshot in a passive
   * effect after render, a tick had landed in between, the value differed, and
   * React re-rendered to catch up — into a tick that had already changed it
   * again. That is "Maximum update depth exceeded", and the busier the feed
   * the more certain it was.
   */
  private readonly quotes = new Map<string, Quote>();
  /** Ticks land here and stay invisible to React until `flush` publishes them. */
  private readonly pending = new Map<string, Quote>();
  private readonly listeners = new Map<string, Set<QuoteListener>>();
  private readonly dirty = new Set<string>();

  /** Listeners that want to know when ANY symbol changed (used sparingly). */
  private readonly globalListeners = new Set<QuoteListener>();

  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private globalDirty = false;

  // ── Reads ────────────────────────────────────────────────────────

  /**
   * Returns a STABLE reference. `useSyncExternalStore` compares snapshots
   * by identity, so returning a fresh object here would re-render on every
   * poll and, in React 18, loop infinitely.
   */
  getQuote(symbol: string): Quote | null {
    return this.quotes.get(symbol) ?? null;
  }

  getAll(): ReadonlyMap<string, Quote> {
    return this.quotes;
  }

  hasQuote(symbol: string): boolean {
    return this.quotes.has(symbol);
  }

  // ── Subscriptions ────────────────────────────────────────────────

  subscribe(symbol: string, listener: QuoteListener): () => void {
    let set = this.listeners.get(symbol);
    if (!set) {
      set = new Set();
      this.listeners.set(symbol, set);
    }
    set.add(listener);

    return () => {
      const current = this.listeners.get(symbol);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) this.listeners.delete(symbol);
    };
  }

  subscribeAll(listener: QuoteListener): () => void {
    this.globalListeners.add(listener);
    return () => {
      this.globalListeners.delete(listener);
    };
  }

  // ── Writes ───────────────────────────────────────────────────────

  /**
   * Merges a tick into the book.
   *
   * Merge, never replace: feeds send partial frames (a trade print with
   * only `lastPrice`, a book update with only bid/ask). Overwriting would
   * blank the day's high/low every time a trade ticked, so a field that is
   * absent from THIS frame keeps its previous value.
   */
  applyTick(symbol: string, event: TickerEvent): void {
    // Merge onto the newest value we hold, published or not — otherwise two
    // ticks inside one flush window would both build on the older published
    // quote and the first one's fields would be lost.
    const previous = this.latest(symbol);
    const next = this.merge(symbol, previous, event);
    if (next === previous) return;

    this.pending.set(symbol, next);
    this.dirty.add(symbol);
    this.globalDirty = true;
  }

  /** Seeds the book from a REST snapshot without faking a tick timestamp. */
  seed(symbol: string, quote: Quote): void {
    const previous = this.latest(symbol);
    // A live tick always wins over a slower REST snapshot that arrived after.
    if (previous && previous.ts > quote.ts) return;
    this.pending.set(symbol, quote);
    this.dirty.add(symbol);
    this.globalDirty = true;
  }

  /** Newest value for a symbol, pending included. Never read by React. */
  private latest(symbol: string): Quote | null {
    return this.pending.get(symbol) ?? this.quotes.get(symbol) ?? null;
  }

  private merge(symbol: string, previous: Quote | null, event: TickerEvent): Quote {
    const last = event.lastPrice ?? previous?.last ?? null;
    const previousLast = previous?.last ?? null;

    let direction: TickDirection = 'flat';
    if (last !== null && previousLast !== null && last !== previousLast) {
      const a = toNumberOrNull(last);
      const b = toNumberOrNull(previousLast);
      if (a !== null && b !== null) direction = a > b ? 'up' : a < b ? 'down' : 'flat';
    }

    const previousClose = previous?.previousClose ?? null;
    let change = previous?.change ?? null;
    const lastNum = toNumberOrNull(last);
    const closeNum = toNumberOrNull(previousClose);
    if (lastNum !== null && closeNum !== null) change = (lastNum - closeNum).toFixed(8);

    return {
      symbol,
      bid: event.bid ?? previous?.bid ?? null,
      ask: event.ask ?? previous?.ask ?? null,
      last,
      change,
      changePercent: event.change24h ?? previous?.changePercent ?? null,
      dayHigh: event.dayHigh ?? previous?.dayHigh ?? null,
      dayLow: event.dayLow ?? previous?.dayLow ?? null,
      open: previous?.open ?? null,
      previousClose,
      volume: event.volume24h ?? previous?.volume ?? null,
      // The SERVER's stamp. Using Date.now() here would make every quote
      // look perpetually fresh and break the staleness indicator.
      ts: event.ts ?? Date.now(),
      ...(event.source !== undefined ? { source: event.source } : {}),
      direction,
    };
  }

  // ── Flush loop ───────────────────────────────────────────────────

  start(): void {
    if (this.flushTimer) return;
    this.flushTimer = setInterval(() => this.flush(), ENV.quoteFlushMs);
  }

  stop(): void {
    if (this.flushTimer) clearInterval(this.flushTimer);
    this.flushTimer = null;
  }

  /**
   * Notifies subscribers of changed symbols only.
   *
   * Runs on a fixed interval rather than per tick, so a symbol printing
   * 50 times a second still paints at most once per flush window.
   */
  private flush(): void {
    if (this.dirty.size === 0) return;

    // Publish FIRST, then notify. The snapshot React reads therefore changes
    // only at this instant, and every listener it wakes sees the same value it
    // will still see when React re-reads it after the render commits.
    for (const [symbol, quote] of this.pending) this.quotes.set(symbol, quote);
    this.pending.clear();

    for (const symbol of this.dirty) {
      const set = this.listeners.get(symbol);
      if (!set) continue;
      for (const listener of set) listener();
    }
    this.dirty.clear();

    if (this.globalDirty) {
      this.globalDirty = false;
      for (const listener of this.globalListeners) listener();
    }
  }

  /** Sign-out: a new trader must never see the old session's prices. */
  clear(): void {
    this.quotes.clear();
    this.pending.clear();
    this.dirty.clear();
    this.globalDirty = false;
  }
}

export const quoteBook = new QuoteBook();
