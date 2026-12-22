/**
 * Decimal-string helpers.
 *
 * The backend speaks decimal strings because IEEE-754 cannot represent
 * 0.1 exactly, and a trading ledger cannot afford that. This module keeps
 * values as strings for TRANSPORT and comparison, and converts to number
 * only for arithmetic that is display-only (P&L estimates, chart points).
 *
 * Rule of thumb used throughout the app:
 *   - Anything going to the server  -> string, untouched.
 *   - Anything drawn on screen      -> number is fine.
 */

/** Parses a decimal string to a number, or returns `fallback` if unusable. */
export const toNumber = (value: string | number | null | undefined, fallback = 0): number => {
  if (value === null || value === undefined || value === '') return fallback;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
};

/** Like `toNumber` but preserves "absent" so callers can render a dash. */
export const toNumberOrNull = (value: string | number | null | undefined): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
};

export const isValidDecimal = (value: string): boolean =>
  /^-?\d*\.?\d+$/.test(value.trim()) && Number.isFinite(Number(value));

export const isPositiveDecimal = (value: string): boolean =>
  isValidDecimal(value) && Number(value) > 0;

/** Counts decimal places without losing trailing zeros to a float round-trip. */
export const decimalPlaces = (value: string): number => {
  const dot = value.indexOf('.');
  return dot === -1 ? 0 : value.length - dot - 1;
};

/**
 * Is `value` an exact multiple of `step`? Done in integer space because
 * `0.3 % 0.1` is 0.09999999999999998 in floating point, which would reject
 * a perfectly valid 0.30 lot order.
 */
export const isMultipleOf = (value: string, step: string): boolean => {
  const stepNum = toNumber(step);
  if (stepNum <= 0) return true;
  const scale = 10 ** Math.max(decimalPlaces(value), decimalPlaces(step));
  const v = Math.round(toNumber(value) * scale);
  const s = Math.round(stepNum * scale);
  if (s === 0) return true;
  return v % s === 0;
};

/** Rounds to the nearest `step`, returned as a string at the step's precision. */
export const roundToStep = (value: number, step: string): string => {
  const stepNum = toNumber(step);
  if (stepNum <= 0) return String(value);
  const places = decimalPlaces(step);
  const rounded = Math.round(value / stepNum) * stepNum;
  return rounded.toFixed(places);
};

export const clamp = (value: number, min: number, max: number): number =>
  Math.min(Math.max(value, min), max);

/**
 * Compares two decimal strings without converting to float where the
 * strings are already identical — the common case for an unchanged tick.
 */
export const decimalEquals = (
  a: string | null | undefined,
  b: string | null | undefined,
): boolean => {
  if (a === b) return true;
  if (a === null || a === undefined || b === null || b === undefined) return false;
  return toNumber(a) === toNumber(b);
};

/**
 * Floating P&L for display.
 *
 * DISPLAY ONLY. The authoritative figure comes from the backend; this is
 * the between-syncs estimate that lets the number move with the tick, and
 * the UI marks it as an estimate when it diverges from the server value.
 */
export const estimatePnl = (params: {
  side: 'BUY' | 'SELL';
  quantity: string;
  entryPrice: string;
  currentPrice: string;
  contractSize?: number;
}): number => {
  const qty = toNumber(params.quantity);
  const entry = toNumber(params.entryPrice);
  const current = toNumber(params.currentPrice);
  const contract = params.contractSize ?? 1;
  if (qty === 0 || entry === 0 || current === 0) return 0;
  const delta = params.side === 'BUY' ? current - entry : entry - current;
  return delta * qty * contract;
};

/** P&L as a percentage of the capital actually committed (margin). */
export const pnlPercent = (pnl: number, margin: string | number): number | null => {
  const m = toNumber(margin);
  if (m <= 0) return null;
  return (pnl / m) * 100;
};

/**
 * Spread in the instrument's own price units, plus a pip-style figure.
 * Returns null when either side of the book is missing — showing "0.0"
 * for an absent ask would imply a tighter market than exists.
 */
export const spread = (
  bid: string | null,
  ask: string | null,
  pricePrecision: number,
): { absolute: number; points: number } | null => {
  const b = toNumberOrNull(bid);
  const a = toNumberOrNull(ask);
  if (b === null || a === null) return null;
  const absolute = a - b;
  const points = absolute * 10 ** pricePrecision;
  return { absolute, points: Math.round(points * 10) / 10 };
};
