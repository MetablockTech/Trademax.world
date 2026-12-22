/**
 * Currency / FX conversion service.
 *
 * Single source of truth for the live USD↔INR rate the rest of the
 * backend uses to normalise deposits / withdrawals into the canonical
 * USD wallet. The route layer (`/api/fx/usdinr`) used to own its own
 * cache + upstream fetch — that's now lifted in here so controllers
 * (deposit / withdrawal / convert) can also reach the same cached rate.
 *
 * Supported pairs (today): USD↔INR.
 *
 * ── Unsupported currencies ──────────────────────────────────────────
 * Anything else (EUR, USDT, BTC …) has no quote here. There are two honest
 * things to do with that, and which one is right depends entirely on the
 * CALLER, so it is the caller's to choose:
 *
 *   strict: true   throw MISSING_RATE. For any leg that MOVES MONEY — a
 *                  deposit credit, a withdrawal payout, a fee debit. A 1:1
 *                  guess there changes what someone owns: ₹1000 paid out as
 *                  $1000, or one BTC credited as one dollar.
 *
 *   strict: false  pass the amount through at 1:1 AND log it. For display
 *                  and for internal estimates, where a missing rate should
 *                  degrade rather than take the screen down. It is no longer
 *                  SILENT, which is what made the old behaviour dangerous:
 *                  nothing anywhere recorded that a guess had been made.
 *
 * `fxQuote.service` is the richer path (per-method deposit/withdrawal rates,
 * manual overrides) and already refuses rather than guesses. This service is
 * the fallback for callers that have no payment method in hand.
 */

const { AppError } = require('../utils/errors');

const FALLBACK = Number(process.env.USDINR_FALLBACK) || 83;
const TTL_MS = 5 * 60 * 1000;
const UPSTREAM_TIMEOUT_MS = 7000;
// Sanity bounds — refuse a rate that looks tampered (off by >2x).
const MIN_RATE = FALLBACK * 0.5;
const MAX_RATE = FALLBACK * 2;

let cachedRate = FALLBACK;
let cachedAt = 0;
let inflight = null;

/** Currencies this service can actually quote. */
const SUPPORTED = new Set(['USD', 'INR']);

/**
 * One warning per currency per process, not one per conversion.
 *
 * A dashboard that polls would otherwise bury the log in the same line a few
 * times a second, which hides the signal as effectively as not logging at all.
 */
const warned = new Set();
const warnFallback = (cur, where) => {
  if (warned.has(cur)) return;
  warned.add(cur);
  console.warn(
    `[currency] no rate for ${cur} — ${where} used 1:1 with USD. ` +
    'This is a display-only fallback; money legs pass { strict: true } and refuse.',
  );
};

const missingRate = (cur) => new AppError(
  `No exchange rate is configured for ${cur}. This amount cannot be converted, ` +
  'so it has not been moved.',
  400,
  'MISSING_RATE',
  { currency: cur, supported: [...SUPPORTED] },
);

const fetchUpstream = async () => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const res = await fetch('https://api.frankfurter.app/latest?from=USD&to=INR', { signal: ctrl.signal });
    if (!res.ok) throw new Error(`upstream status ${res.status}`);
    const json = await res.json();
    const rate = Number(json && json.rates && json.rates.INR);
    if (!Number.isFinite(rate) || rate < MIN_RATE || rate > MAX_RATE) {
      throw new Error('upstream payload invalid or out of range');
    }
    return rate;
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Returns the live USD→INR rate. Cached for 5 minutes. Falls back to
 * the env-configured rate if the upstream is unreachable.
 *
 * Note this fallback is a CONFIGURED rate, not a 1:1 guess — an INR amount
 * converted while the upstream is down is stale, not wrong by a factor of 83.
 */
async function getUsdInrRate() {
  const now = Date.now();
  if (now - cachedAt < TTL_MS && cachedAt > 0) return cachedRate;
  if (!inflight) {
    inflight = fetchUpstream()
      .then((r) => { cachedRate = r; cachedAt = Date.now(); return r; })
      .catch(() => { cachedAt = Date.now(); return cachedRate; })
      .finally(() => { inflight = null; });
  }
  return inflight;
}

/**
 * Convert any supported currency to the BASE currency (USD).
 *
 * @param {string} currency
 * @param {number|string} amount
 * @param {object}  [opts]
 * @param {boolean} [opts.strict=false]  throw instead of guessing — see above
 * @returns {Promise<{baseCurrency, baseAmount, rate, originalCurrency, originalAmount}>}
 */
async function toBase(currency, amount, { strict = false } = {}) {
  const cur = String(currency || 'USD').toUpperCase();
  const amt = Number(amount);

  // `Number(null)` and `Number('')` are both 0, so a missing amount would
  // otherwise convert cleanly to nothing — which on a money leg hides a
  // caller bug behind a zero credit.
  const missing = amount === null || amount === undefined || amount === '';
  if (missing || !Number.isFinite(amt) || amt < 0) {
    // Zero is the safe answer for a screen. On a money leg it is a lie: the
    // caller asked to convert something and would credit nothing.
    if (strict) {
      throw new AppError(
        `Cannot convert ${JSON.stringify(amount)} ${cur} — it is not a positive amount.`,
        400,
        'INVALID_AMOUNT',
        { currency: cur, amount },
      );
    }
    return { baseCurrency: 'USD', baseAmount: 0, rate: 1, originalCurrency: cur, originalAmount: 0 };
  }

  if (cur === 'USD') {
    return { baseCurrency: 'USD', baseAmount: amt, rate: 1, originalCurrency: cur, originalAmount: amt };
  }

  if (cur === 'INR') {
    const rate = await getUsdInrRate();
    return {
      baseCurrency: 'USD',
      baseAmount: Number((amt / rate).toFixed(2)),
      rate,
      originalCurrency: 'INR',
      originalAmount: amt,
    };
  }

  // USDT / BTC / EUR / … — no quote exists for this pair.
  if (strict) throw missingRate(cur);
  warnFallback(cur, 'toBase');
  return { baseCurrency: 'USD', baseAmount: amt, rate: 1, originalCurrency: cur, originalAmount: amt };
}

/**
 * Convert from the BASE currency (USD) to any supported display currency.
 *
 * @param {string} currency
 * @param {number|string} usdAmount
 * @param {object}  [opts]
 * @param {boolean} [opts.strict=false]
 * @returns {Promise<number>}
 */
async function fromBase(currency, usdAmount, { strict = false } = {}) {
  const cur = String(currency || 'USD').toUpperCase();
  const amt = Number(usdAmount);

  const missing = usdAmount === null || usdAmount === undefined || usdAmount === '';
  if (missing || !Number.isFinite(amt)) {
    if (strict) {
      throw new AppError(
        `Cannot convert ${JSON.stringify(usdAmount)} USD to ${cur} — it is not a number.`,
        400,
        'INVALID_AMOUNT',
        { currency: cur, amount: usdAmount },
      );
    }
    return 0;
  }

  if (cur === 'USD') return amt;
  if (cur === 'INR') return amt * (await getUsdInrRate());

  if (strict) throw missingRate(cur);
  warnFallback(cur, 'fromBase');
  return amt;
}

/** True when this service can quote the currency at all. */
const isSupported = (currency) => SUPPORTED.has(String(currency || '').toUpperCase());

module.exports = { getUsdInrRate, toBase, fromBase, isSupported, SUPPORTED };
