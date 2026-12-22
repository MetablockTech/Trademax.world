import { useCallback, useEffect, useMemo, useState } from 'react';

import { marketsApi } from '@/api/markets.api';
import type { NormalisedError } from '@/types/api';
import type { Instrument } from '@/types/market';
import { isNormalisedError, normaliseError } from '@/utils/errors';
import type { MarketRow } from '@/utils/markets';
import { seedQuotes } from '@/websocket/marketData';
import { quoteBook } from '@/websocket/quoteBook';

/**
 * The whole trader catalog, for the Markets screens.
 *
 * The instruments store holds the trader's WATCHLIST (what Quotes shows);
 * Markets ranks across everything, as the web's Explore does, so it reads
 * `/instruments` itself. One copy per session, re-read after five minutes —
 * reference data barely moves, and the prices come from the quote book.
 */

const TTL_MS = 5 * 60_000;
let cache: { at: number; rows: Instrument[] } | null = null;
let inflight: Promise<Instrument[]> | null = null;

const fetchCatalog = (force: boolean): Promise<Instrument[]> => {
  if (!force && cache && Date.now() - cache.at < TTL_MS) return Promise.resolve(cache.rows);
  if (inflight) return inflight;
  inflight = marketsApi
    .catalog()
    .then((rows) => {
      // Prime the book so every card paints with the snapshot price at once.
      seedQuotes(rows.map((r) => r.quote));
      cache = { at: Date.now(), rows: rows.map((r) => r.instrument) };
      return cache.rows;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
};

/** Forget the catalog — it is filtered per user, so it must not outlive a sign-out. */
export const clearMarketCatalog = (): void => {
  cache = null;
};

export const useMarketCatalog = (): {
  instruments: Instrument[];
  loading: boolean;
  error: NormalisedError | null;
  reload: () => Promise<void>;
} => {
  const [instruments, setInstruments] = useState<Instrument[]>(cache?.rows ?? []);
  const [loading, setLoading] = useState(!cache);
  const [error, setError] = useState<NormalisedError | null>(null);

  const load = useCallback(async (force: boolean) => {
    try {
      setInstruments(await fetchCatalog(force));
      setError(null);
    } catch (e) {
      setError(isNormalisedError(e) ? e : normaliseError(e, 'markets.catalog'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
  }, [load]);

  const reload = useCallback(() => load(true), [load]);
  return { instruments, loading, error, reload };
};

const toNum = (v: string | null | undefined): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * The catalog joined to the quote book, re-read every `everyMs`.
 *
 * A ranking that re-sorted on every tick would make the lists jump under a
 * finger; the web's Explore re-ranks as ticks land, a phone re-ranks every
 * few seconds. The rows on screen still tick live through their own quote
 * hooks.
 */
export const useMarketRows = (instruments: readonly Instrument[], everyMs = 3_000): MarketRow[] => {
  const [stamp, setStamp] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setStamp((s) => s + 1), everyMs);
    return () => clearInterval(id);
  }, [everyMs]);

  return useMemo(() => {
    const book = quoteBook.getAll();
    return instruments.map((instrument): MarketRow => {
      const q = book.get(instrument.symbol);
      return {
        instrument,
        last: q?.last ?? q?.bid ?? null,
        change: q?.changePercent !== undefined && q?.changePercent !== null && Number.isFinite(q.changePercent) ? q.changePercent : null,
        volume: toNum(q?.volume),
      };
    });
    // `stamp` re-reads the book on the timer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [instruments, stamp]);
};
