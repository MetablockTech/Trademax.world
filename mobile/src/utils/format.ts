import { toNumber, toNumberOrNull } from './decimal';

/** Shown wherever a value is genuinely unknown, never "0.00". */
export const EMPTY = '—';

/**
 * Formats a price at the instrument's own precision.
 *
 * Note this takes the precision from the INSTRUMENT, not from the string
 * that arrived — a feed sending "1.1" for EURUSD must still render as
 * 1.10000 so the column stays aligned and the trader reads the pip.
 */
export const formatPrice = (
  value: string | number | null | undefined,
  precision = 2,
): string => {
  const n = toNumberOrNull(value);
  if (n === null) return EMPTY;
  return n.toFixed(precision);
};

/**
 * Splits a price so the last two digits can be rendered larger — the
 * convention on trading terminals, where the pip is what you scan for.
 */
export const splitPrice = (
  value: string | number | null | undefined,
  precision = 2,
): { head: string; pip: string; tail: string } | null => {
  const formatted = formatPrice(value, precision);
  if (formatted === EMPTY) return null;
  if (formatted.length < 3) return { head: formatted, pip: '', tail: '' };
  // Last digit is the fractional pip, the two before it are the pip.
  const tail = precision >= 3 ? formatted.slice(-1) : '';
  const rest = precision >= 3 ? formatted.slice(0, -1) : formatted;
  const pip = rest.slice(-2);
  const head = rest.slice(0, -2);
  return { head, pip, tail };
};

export const formatVolume = (value: string | number | null | undefined, precision = 2): string => {
  const n = toNumberOrNull(value);
  if (n === null) return EMPTY;
  return n.toFixed(precision);
};

/** Signed money, always with an explicit + so a gain is unmistakable. */
export const formatSignedMoney = (
  value: string | number | null | undefined,
  currency = 'USD',
  precision = 2,
): string => {
  const n = toNumberOrNull(value);
  if (n === null) return EMPTY;
  const sign = n > 0 ? '+' : '';
  return `${sign}${formatMoney(n, currency, precision)}`;
};

const CURRENCY_SYMBOLS: Record<string, string> = {
  USD: '$',
  EUR: '€',
  GBP: '£',
  JPY: '¥',
  INR: '₹',
  USC: '¢',
};

export const currencySymbol = (currency: string): string =>
  CURRENCY_SYMBOLS[currency.toUpperCase()] ?? '';

export const formatMoney = (
  value: string | number | null | undefined,
  currency = 'USD',
  precision = 2,
): string => {
  const n = toNumberOrNull(value);
  if (n === null) return EMPTY;
  const symbol = currencySymbol(currency);
  const abs = Math.abs(n).toFixed(precision);
  const grouped = groupThousands(abs);
  const sign = n < 0 ? '-' : '';
  return symbol ? `${sign}${symbol}${grouped}` : `${sign}${grouped} ${currency}`;
};

export const groupThousands = (value: string): string => {
  const [whole = '0', frac] = value.split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return frac ? `${grouped}.${frac}` : grouped;
};

export const formatPercent = (
  value: number | null | undefined,
  precision = 2,
  signed = true,
): string => {
  if (value === null || value === undefined || !Number.isFinite(value)) return EMPTY;
  const sign = signed && value > 0 ? '+' : '';
  return `${sign}${value.toFixed(precision)}%`;
};

/** Compact figure for volume columns: 1.2K, 3.4M, 1.1B. */
export const formatCompact = (value: string | number | null | undefined): string => {
  const n = toNumberOrNull(value);
  if (n === null) return EMPTY;
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return n.toFixed(2);
};

const pad = (n: number): string => String(n).padStart(2, '0');

/** HH:MM:SS — the stamp used by the "Last updated" indicator (§14). */
export const formatClock = (ts: number | null | undefined): string => {
  if (!ts) return EMPTY;
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

export const formatDateTime = (value: string | number | null | undefined): string => {
  if (!value) return EMPTY;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return EMPTY;
  return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${pad(
    d.getHours(),
  )}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

export const formatDate = (value: string | number | null | undefined): string => {
  if (!value) return EMPTY;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return EMPTY;
  return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}`;
};

/** "3s ago" / "4m ago" — how stale the last tick is. */
export const formatAge = (ts: number | null | undefined, now = Date.now()): string => {
  if (!ts) return EMPTY;
  const seconds = Math.max(0, Math.floor((now - ts) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
};

/**
 * Margin level, to 2dp with a % suffix — until the number stops meaning
 * anything.
 *
 * A trader with 9,961 equity against 0.15 of margin has a margin level of
 * 6,433,995.81%. That is arithmetically right and completely useless: the
 * digits carry no information a trader can act on, and a figure that wide
 * pushes every neighbouring number out of its column. Past 10,000% the honest
 * reading is simply "nowhere near a margin call", so say that instead of
 * printing seven digits of noise.
 */
const MARGIN_LEVEL_READABLE_MAX = 10_000;

export const formatMarginLevel = (value: number | null | undefined): string => {
  if (value === null || value === undefined || !Number.isFinite(value)) return EMPTY;
  if (value > MARGIN_LEVEL_READABLE_MAX) return '>10,000%';
  return `${value.toFixed(2)}%`;
};

export const formatLeverage = (leverage: number | null | undefined): string =>
  leverage && leverage > 0 ? `1:${Math.round(leverage)}` : EMPTY;

export const sideLabel = (side: 'BUY' | 'SELL'): string => (side === 'BUY' ? 'Buy' : 'Sell');

/** "EURUSD, buy 0.01" — the one-line position descriptor. */
export const positionTitle = (
  symbol: string,
  side: 'BUY' | 'SELL',
  quantity: string,
  precision = 2,
): string => `${symbol}, ${side.toLowerCase()} ${toNumber(quantity).toFixed(precision)}`;
