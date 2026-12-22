import { ENDPOINTS } from '@/constants/env';
import { FX_COLD_START_USD_INR, knownUsdInr, rememberUsdInr } from '@/services/fxMemory';
import { logger } from '@/utils/logger';

import { get } from './client';

/**
 * USD→INR, from the same place the web client reads it.
 *
 * This exists because the two clients disagreed about a balance. A wallet
 * holding ₹6,992.66 and $30.99 read as ₹9,720.14 on mobile and ₹9,962.51 on
 * web — a ₹242 gap that looked like a bug in the totalling and was not. Mobile
 * converted at a hardcoded 88 while the web asked the server, which answered
 * 95.82. Neither sum was wrong; one of them was using a made-up rate.
 *
 * A constant cannot be right for long, and money figures are exactly where
 * being quietly out of date is least acceptable — so the rate is fetched, and
 * the one fallback lives in services/fxMemory.
 */
const TTL_MS = 5 * 60 * 1000;

let cached: number | null = null;
let cachedAt = 0;
let inflight: Promise<number> | null = null;

interface RawRate {
  rate?: number;
  source?: string;
}

/**
 * The rate to convert with. Never throws: a balance screen that fails because
 * an FX lookup timed out is worse than one showing a rate a few minutes old.
 * A STALE cached rate is preferred over the constant, because it was real.
 */
export const usdInrRate = async (): Promise<number> => {
  const fresh = cached !== null && Date.now() - cachedAt < TTL_MS;
  if (fresh) return cached as number;
  if (inflight) return inflight;

  inflight = (async () => {
    try {
      const raw = await get<RawRate>(ENDPOINTS.fxUsdInr, {}, 'fx.usdinr');
      const rate = Number(raw?.rate);
      if (Number.isFinite(rate) && rate > 0) {
        cached = rate;
        cachedAt = Date.now();
        // Kept for the next cold start (services/fxMemory, fxPersist).
        rememberUsdInr(rate);
        return rate;
      }
      throw new Error(`unusable rate: ${String(raw?.rate)}`);
    } catch (error) {
      logger.warn('[fx] usdinr lookup failed, using last known rate', { error });
      // A rate the server gave — this session, else a past one — before the cold start.
      return cached ?? knownUsdInr() ?? FX_COLD_START_USD_INR;
    } finally {
      inflight = null;
    }
  })();

  return inflight;
};

/** Sign-out: the next trader should not inherit this session's cached rate. */
export const resetFxCache = (): void => {
  cached = null;
  cachedAt = 0;
};
