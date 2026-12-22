export const fmtNum = (v, decimals = 2) => {
  const n = Number(v);
  if (!isFinite(n)) return '0';
  return n.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
};
export const fmtMoney = (v) => `$${fmtNum(v, 2)}`;
export const fmtDate = (d) => (d ? new Date(d).toLocaleString() : '-');

/**
 * Tailwind font-size class for a value that has no bounded width.
 *
 * A lifetime total can run to "$10,000,000,062,191.00" — twenty-two characters
 * in a card sized for eight. Stepping the size down keeps the EXACT figure
 * readable, which is the point of a finance screen; abbreviating to "$10.0T"
 * would not be. Pair it with `truncate` + `min-w-0` + a `title`, so anything
 * that still does not fit clips inside its own card instead of running across
 * the next one.
 *
 * Thresholds are tuned to a 5-per-row grid at its narrowest, where cards are
 * tightest.
 */
export const fitValue = (value, big = false) => {
  const n = String(value ?? '').length;
  if (n > 20) return 'text-sm';
  if (n > 16) return 'text-base';
  if (n > 12) return big ? 'text-xl' : 'text-lg';
  return big ? 'text-2xl' : 'text-xl';
};

/**
 * Short form for axis ticks and other places with a hard pixel budget.
 * Unlike a card value, an axis label has no room to shrink into and no hover
 * to fall back on, so here abbreviating IS the right trade.
 */
export const fmtCompact = (v) => {
  const n = Number(v);
  if (!isFinite(n)) return '0';
  return n.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 1 });
};
