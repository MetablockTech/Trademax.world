/**
 * The USD→INR rate the app falls back to when it cannot ask the server.
 *
 * The rate itself is the SERVER's (GET /api/fx/usdinr — a live market rate,
 * which is the right source: an admin typing an exchange rate would be worse).
 * This module only answers "what do we use if that call fails?":
 *
 *   1. the last rate the server gave — kept here in memory, and kept on the
 *      device between launches by services/fxPersist;
 *   2. only on a device that has never once reached the server, the number
 *      below.
 *
 * It used to be three separate 88s (api/fx.api, utils/funds, utils/
 * walletTotals). One number, one place, and in practice never used once the
 * app has been online.
 *
 * No imports, on purpose: the money utilities read this, and they are tested
 * without the native storage module.
 */
export const FX_COLD_START_USD_INR = 88;

let known: number | null = null;
const listeners = new Set<(rate: number) => void>();

const usable = (rate: unknown): rate is number => typeof rate === 'number' && Number.isFinite(rate) && rate > 0;

/** The last real rate seen on this device, or null. */
export const knownUsdInr = (): number | null => known;

/** A rate the server gave. Anything unusable is ignored. */
export const rememberUsdInr = (rate: unknown): void => {
  if (!usable(rate) || rate === known) return;
  known = rate;
  listeners.forEach((l) => l(rate));
};

export const onUsdInrRemembered = (listener: (rate: number) => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** `rate` when it is usable, else the last real one, else the cold start. */
export const usdInrOr = (rate: number | null | undefined): number =>
  (usable(rate) ? rate : known ?? FX_COLD_START_USD_INR);

/** Tests only. */
export const _resetUsdInrMemory = (): void => {
  known = null;
  listeners.clear();
};
