import { ENV } from '@/constants/env';
import { mockFeed } from '@/services/mock/mockFeed';
import type { Quote } from '@/types/market';
import type { CandleEvent, TickerEvent } from '@/types/ws';
import { candlesChannel, tickerChannel } from '@/types/ws';
import { logger } from '@/utils/logger';

import { quoteBook } from './quoteBook';
import { wsManager } from './WebSocketManager';

/**
 * Market data facade.
 *
 * Screens ask for a SYMBOL; this module owns the mapping from symbols to
 * channels, the reference counting that keeps one subscription per symbol
 * no matter how many views want it, and the routing of ticks into the
 * quote book.
 *
 * It is also the seam where the development mock feed plugs in, so the
 * rest of the app has exactly one code path whether prices are real or
 * simulated — and the simulated ones stay quarantined behind `ENV`.
 */

interface SymbolSubscription {
  count: number;
  release: () => void;
}

const symbolSubscriptions = new Map<string, SymbolSubscription>();

const handleTick = (symbol: string, data: unknown): void => {
  const event = data as TickerEvent;
  if (!event || typeof event !== 'object') return;
  quoteBook.applyTick(symbol, event);
};

/**
 * Subscribes to a symbol's price stream. Returns a release function.
 *
 * Calling this five times for EURUSD opens ONE server subscription; the
 * fifth release closes it.
 */
export const subscribeSymbol = (symbol: string): (() => void) => {
  const key = symbol.toUpperCase();
  const existing = symbolSubscriptions.get(key);

  if (existing) {
    existing.count += 1;
    return () => releaseSymbol(key);
  }

  let release: () => void;

  if (ENV.enableMockFeed) {
    mockFeed.subscribe(key);
    const off = mockFeed.onTick((tickSymbol, event) => {
      if (tickSymbol === key) handleTick(key, event);
    });
    release = () => {
      off();
      mockFeed.unsubscribe(key);
    };
  } else {
    release = wsManager.subscribe(tickerChannel(key), (data) => handleTick(key, data));
  }

  symbolSubscriptions.set(key, { count: 1, release });
  return () => releaseSymbol(key);
};

const releaseSymbol = (key: string): void => {
  const entry = symbolSubscriptions.get(key);
  if (!entry) return;
  entry.count -= 1;
  if (entry.count > 0) return;
  entry.release();
  symbolSubscriptions.delete(key);
};

/**
 * Subscribes to many symbols at once and returns a single release for all
 * of them — what a watchlist screen wants on mount/unmount.
 */
export const subscribeSymbols = (symbols: readonly string[]): (() => void) => {
  const releases = symbols.map((s) => subscribeSymbol(s));
  return () => {
    for (const release of releases) release();
  };
};

/**
 * Live candle stream for the chart.
 *
 * Kept separate from the ticker subscription because the chart needs
 * BUCKETED updates, and because a chart unmount must not tear down the
 * price feed that the order panel above it still depends on.
 */
export const subscribeCandles = (
  symbol: string,
  timeframe: string,
  onCandle: (candle: CandleEvent) => void,
): (() => void) => {
  if (ENV.enableMockFeed) {
    // The mock feed emits ticks only; the chart builds its own bucket from
    // them, which is enough to exercise the incremental-update path.
    return () => undefined;
  }
  return wsManager.subscribe(candlesChannel(symbol, timeframe), (data) => {
    const event = data as CandleEvent;
    if (!event || typeof event !== 'object') return;
    onCandle(event);
  });
};

/** Seeds the book from REST so rows render before the first tick lands. */
export const seedQuotes = (quotes: readonly (Quote | null)[]): void => {
  for (const quote of quotes) {
    if (quote) quoteBook.seed(quote.symbol, quote);
  }
};

export const startMarketData = (): void => {
  quoteBook.start();
  if (ENV.enableMockFeed) {
    mockFeed.start();
    logger.warn('[marketData] running on SIMULATED prices');
    return;
  }
  void wsManager.connect();
};

export const stopMarketData = (): void => {
  quoteBook.stop();
  mockFeed.stop();
  wsManager.disconnect();
  for (const [, entry] of symbolSubscriptions) entry.release();
  symbolSubscriptions.clear();
  quoteBook.clear();
};

/** True when the prices on screen are synthetic — drives the dev badge. */
export const isSimulated = (): boolean => ENV.enableMockFeed;
