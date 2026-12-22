import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';

import type { Quote, TickDirection } from '@/types/market';
import { subscribeSymbol, subscribeSymbols } from '@/websocket/marketData';
import { quoteBook } from '@/websocket/quoteBook';

/**
 * Subscribes a component to ONE symbol's quote.
 *
 * This is the hook that keeps the app fast under load. `useSyncExternalStore`
 * subscribes to the quote book's per-symbol listener set, so a component
 * re-renders if and only if THAT symbol ticked. A watchlist of 200 rows
 * receiving 200 ticks a second performs 200 tiny row renders, not 200
 * renders of the whole list (spec 19).
 *
 * The returned object is the book's own stable reference — it changes
 * identity only when the quote actually changed.
 */
export const useQuote = (symbol: string): Quote | null => {
  const key = symbol.toUpperCase();

  const subscribe = useCallback(
    (onChange: () => void) => quoteBook.subscribe(key, onChange),
    [key],
  );

  const getSnapshot = useCallback(() => quoteBook.getQuote(key), [key]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
};

/**
 * Opens the market data subscription for a symbol for as long as the
 * component is mounted, and reads its quote.
 *
 * Use this on a DETAIL screen. On a list, subscribe once for the whole
 * visible set with `useSymbolSubscriptions` and read rows with `useQuote`
 * — otherwise every row mount/unmount churns a server subscription.
 */
export const useLiveQuote = (symbol: string): Quote | null => {
  const key = symbol.toUpperCase();

  useEffect(() => {
    const release = subscribeSymbol(key);
    return release;
  }, [key]);

  return useQuote(key);
};

/**
 * Holds subscriptions for a set of symbols, diffing on change.
 *
 * The join/leave diff matters: re-subscribing the entire watchlist every
 * time one symbol is added would drop and re-open ~200 subscriptions and
 * blank the prices for a frame.
 */
export const useSymbolSubscriptions = (symbols: readonly string[]): void => {
  const activeRef = useRef<Map<string, () => void>>(new Map());
  const key = symbols.join(',');

  useEffect(() => {
    const active = activeRef.current;
    const wanted = new Set(symbols.map((s) => s.toUpperCase()));

    for (const [symbol, release] of active) {
      if (!wanted.has(symbol)) {
        release();
        active.delete(symbol);
      }
    }

    for (const symbol of wanted) {
      if (!active.has(symbol)) {
        active.set(symbol, subscribeSymbol(symbol));
      }
    }
    // `key` is the dependency; `symbols` identity changes every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(
    () => () => {
      for (const release of activeRef.current.values()) release();
      activeRef.current.clear();
    },
    [],
  );
};

/** Subscribes to a fixed set for the component's lifetime. */
export const useFixedSymbols = (symbols: readonly string[]): void => {
  const key = symbols.join(',');
  useEffect(() => {
    const release = subscribeSymbols(symbols);
    return release;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
};

/**
 * Reads only a symbol's last price. A row that shows nothing else will not
 * re-render when the day's high changes.
 */
export const useLastPrice = (symbol: string): string | null => {
  const quote = useQuote(symbol);
  return quote?.last ?? null;
};

export const useTickDirection = (symbol: string): TickDirection => {
  const quote = useQuote(symbol);
  return quote?.direction ?? 'flat';
};
