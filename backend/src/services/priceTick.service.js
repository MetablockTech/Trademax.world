/**
 * priceTick.service.js — the single place a market tick is written to an
 * instrument, and the single place that answers "is this price safe to trade
 * against right now?".
 *
 * WHY THIS EXISTS
 *
 * Feeds die quietly. The socket drops, the provider rate-limits us, a symbol
 * stops being published — and `lastPrice` just sits at its final value. Nothing
 * about that document looks wrong: it holds a plausible number. Meanwhile the
 * real market keeps moving, and B-book keeps filling orders at the frozen
 * price. When the feed recovers the price gaps to where the market actually
 * went, and every fill taken during the freeze is a risk-free win for whoever
 * placed it. That is not a hypothetical: this platform has had gold and silver
 * sit still for days before anyone noticed.
 *
 * Freshness alone does not catch it either, because "the feed is alive but
 * republishing the same number" and "the market is genuinely moving" produce
 * the same `lastPriceUpdatedAt`. So we also track WHEN the price last actually
 * moved, and require BOTH: a recent write, AND a value that has changed within
 * the last MAX_UNCHANGED_MS.
 *
 * ── WHY IT IS A DURATION AND NOT AN EQUALITY CHECK ────────────────────
 * This used to compare the newest tick against the one before it and refuse
 * the moment they matched. That conflated two different things:
 *
 *   • a frozen feed republishing one number — which is the danger, and which
 *     lasted DAYS when it happened here; and
 *   • two consecutive trades at the same price — which on a liquid crypto
 *     pair is not a fault at all, it is Tuesday.
 *
 * So BTCUSD orders were refused at random: whenever an order happened to land
 * between two identical prints, it was told "price has not moved between the
 * last two quotes" and rejected, while the same order a second later filled.
 * A duration separates the two cleanly — days of stillness is still caught,
 * a repeated print is not.
 *
 * Every feed writes through applyTick() so the change clock is kept
 * consistently — a feed that bypasses it leaves `lastChangeAt` stale and its
 * instruments will eventually look frozen.
 * ──────────────────────────────────────────────────────────────────────
 */
const Instrument = require('../models/Instrument');

// How old the newest tick may be before an instrument counts as stale.
const MAX_AGE_MS = Number(process.env.BBOOK_MAX_PRICE_AGE_MS) || 5000;
// How long the price may sit at one value while the feed keeps reporting.
// Generous on purpose: the failure this catches ran for DAYS, so a minute
// catches it with room to spare, while never refusing a symbol that is merely
// quiet or printing repeat trades.
const MAX_UNCHANGED_MS = Number(process.env.BBOOK_MAX_PRICE_UNCHANGED_MS) || 60_000;
// Escape hatch: set BBOOK_PRICE_GUARD=off to fill regardless. Only for an
// incident where the guard itself is the thing that is wrong.
const GUARD_ON = String(process.env.BBOOK_PRICE_GUARD || 'on').toLowerCase() !== 'off';

/**
 * Record a tick, shifting the current values into prevPrice/prevPriceUpdatedAt.
 *
 * Uses an aggregation-pipeline update so the shift reads the document's own
 * current values server-side — a read-then-write would race with the next tick
 * and could copy a value that had already been replaced.
 *
 * @param {object} filter  instrument selector ({_id} or {symbol})
 * @param {string|number} price  the new price
 * @param {Date} [at]  tick timestamp; defaults to now
 */
function applyTick(filter, price, at = new Date()) {
  const next = String(price);
  // Every expression in a single $set stage reads the document as it was
  // BEFORE the stage, so `$lastPrice` below is the previous value even though
  // this same stage replaces it.
  const unchanged = { $eq: [{ $toString: '$lastPrice' }, next] };

  return Instrument.updateOne(filter, [
    {
      $set: {
        // Shifted only on a real change. An unchanged republish used to
        // overwrite prevPrice with the identical value, destroying the last
        // genuinely different price — which is how a healthy feed made its
        // own instrument look frozen.
        prevPrice: { $cond: [unchanged, '$prevPrice', '$lastPrice'] },
        prevPriceUpdatedAt: { $cond: [unchanged, '$prevPriceUpdatedAt', '$lastPriceUpdatedAt'] },
        // When the price last MOVED, as opposed to when a tick last arrived.
        // This is what separates a frozen feed from a quiet market.
        lastChangeAt: { $cond: [unchanged, '$lastChangeAt', at] },
        lastPrice: next,
        lastPriceUpdatedAt: at,
        // Feed-only clock. A fill also stamps lastPriceUpdatedAt, so only this
        // field can answer "when did real market data last arrive?". Stamped
        // even on an unchanged tick: a flat-but-live symbol must still be able
        // to prove it is live.
        feedUpdatedAt: at,
      },
    },
  ]);
}

/**
 * Is this instrument's price live enough to execute against?
 *
 * Two conditions, both required:
 *   1. the newest tick arrived within MAX_AGE_MS of now, and
 *   2. it differs from the tick before it.
 *
 * (2) is skipped when `prevPrice` is absent rather than treated as a failure.
 * A feed that has not been migrated to applyTick(), or an instrument that has
 * only ever received one tick, would otherwise be judged frozen and would halt
 * trading on it — a config gap must not take the platform down. Freshness still
 * applies in that case, which is what catches a dead feed.
 *
 * @returns {{ok: boolean, reason: string|null, ageMs: number|null}}
 */
function checkPriceLiveness(instrument, now = Date.now()) {
  if (!GUARD_ON) return { ok: true, reason: null, ageMs: null };
  if (!instrument) return { ok: false, reason: 'No instrument', ageMs: null };

  // feedUpdatedAt ONLY — see the model comment. lastPriceUpdatedAt is also
  // stamped by our own fills, so a dead feed on an actively-traded symbol would
  // look permanently fresh. No fallback to it: after a deploy an instrument is
  // gated until its first real tick lands (sub-second on a healthy feed), and a
  // symbol whose feed is genuinely broken stays gated. Failing closed is the
  // entire point — an ungated stale price is what costs money.
  const at = instrument.feedUpdatedAt ? new Date(instrument.feedUpdatedAt).getTime() : null;
  if (!at) {
    return { ok: false, reason: 'No live market data for this symbol yet', ageMs: null };
  }

  const ageMs = now - at;
  if (ageMs > MAX_AGE_MS) {
    return {
      ok: false,
      ageMs,
      reason: `No market volume — last quote is ${(ageMs / 1000).toFixed(1)}s old (max ${(MAX_AGE_MS / 1000).toFixed(0)}s)`,
    };
  }

  // Absent is skipped rather than treated as a failure — same carve-out the
  // freshness note above describes. An instrument that has not received a
  // tick since this field was introduced, or a feed not yet writing through
  // applyTick(), must not have trading halted on it by a config gap. The
  // freshness check above is what still catches a genuinely dead feed.
  const changedAt = instrument.lastChangeAt
    ? new Date(instrument.lastChangeAt).getTime()
    : null;
  if (changedAt !== null) {
    const stillMs = now - changedAt;
    if (stillMs > MAX_UNCHANGED_MS) {
      return {
        ok: false,
        ageMs,
        reason:
          `No market volume — price has not moved in ${(stillMs / 1000).toFixed(0)}s `
          + `(max ${(MAX_UNCHANGED_MS / 1000).toFixed(0)}s)`,
      };
    }
  }

  return { ok: true, reason: null, ageMs };
}

module.exports = { applyTick, checkPriceLiveness, MAX_AGE_MS, MAX_UNCHANGED_MS, GUARD_ON };
