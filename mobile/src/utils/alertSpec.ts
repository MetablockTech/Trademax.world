/**
 * The alert vocabulary, as the server defines it (backend/src/utils/alertSpec.js).
 *
 * Only what the app needs to build a form and describe an alert: the series,
 * operators, triggers and intervals, and the words an alert is described in.
 * The server validates what is sent. __tests__/alertSpec.test.ts loads the
 * server's module and fails if anything here drifts from it.
 */

export type SeriesId =
  | 'PRICE' | 'VOLUME' | 'RSI' | 'EMA' | 'SMA' | 'MACD' | 'BB' | 'STOCH' | 'ATR' | 'CCI' | 'WR' | 'VWAP';
export type OperatorId =
  | 'CROSSING' | 'CROSSING_UP' | 'CROSSING_DOWN' | 'GREATER_THAN' | 'LESS_THAN'
  | 'ENTERING_CHANNEL' | 'EXITING_CHANNEL' | 'INSIDE_CHANNEL' | 'OUTSIDE_CHANNEL'
  | 'MOVING_UP' | 'MOVING_DOWN' | 'MOVING_UP_PCT' | 'MOVING_DOWN_PCT';
export type TriggerId = 'ONCE' | 'ONCE_PER_BAR' | 'ONCE_PER_BAR_CLOSE' | 'ONCE_PER_MINUTE';
export type IntervalId = '1m' | '5m' | '15m' | '30m' | '1h' | '4h' | '1d' | '1w';
export type OperatorKind = 'cross' | 'compare' | 'channel' | 'moving';

export interface ParamDef {
  key: string;
  label: string;
  default: number;
  min: number;
  max: number;
  integer: boolean;
}

export interface SeriesDef {
  label: string;
  short: string;
  outputs?: Record<string, string>;
  params: ParamDef[];
}

export interface OperatorDef {
  label: string;
  kind: OperatorKind;
  percent?: true;
}

const len = (d: number, min: number, max: number): ParamDef =>
  ({ key: 'period', label: 'Length', default: d, min, max, integer: true });

export const SERIES: Readonly<Record<SeriesId, SeriesDef>> = Object.freeze({
  PRICE: { label: 'Price', short: 'Price', params: [] },
  VOLUME: { label: 'Volume', short: 'Volume', params: [] },
  RSI: { label: 'RSI', short: 'RSI', params: [len(14, 2, 200)] },
  EMA: { label: 'EMA', short: 'EMA', params: [len(20, 1, 400)] },
  SMA: { label: 'SMA', short: 'SMA', params: [len(20, 1, 400)] },
  MACD: {
    label: 'MACD',
    short: 'MACD',
    outputs: { macd: 'MACD', signal: 'Signal', histogram: 'Histogram' },
    params: [
      { key: 'fast', label: 'Fast', default: 12, min: 1, max: 200, integer: true },
      { key: 'slow', label: 'Slow', default: 26, min: 2, max: 400, integer: true },
      { key: 'signal', label: 'Signal', default: 9, min: 1, max: 200, integer: true },
    ],
  },
  BB: {
    label: 'Bollinger Bands',
    short: 'BB',
    outputs: { upper: 'Upper', middle: 'Basis', lower: 'Lower' },
    params: [
      len(20, 2, 400),
      { key: 'stddev', label: 'StdDev', default: 2, min: 0.1, max: 10, integer: false },
    ],
  },
  STOCH: {
    label: 'Stochastic',
    short: 'Stoch',
    outputs: { k: '%K', d: '%D' },
    params: [
      { key: 'kPeriod', label: '%K', default: 14, min: 1, max: 200, integer: true },
      { key: 'dPeriod', label: '%D', default: 3, min: 1, max: 50, integer: true },
    ],
  },
  ATR: { label: 'ATR', short: 'ATR', params: [len(14, 1, 200)] },
  CCI: { label: 'CCI', short: 'CCI', params: [len(20, 2, 200)] },
  WR: { label: 'Williams %R', short: '%R', params: [len(14, 2, 200)] },
  VWAP: { label: 'VWAP', short: 'VWAP', params: [] },
});

export const OPERATORS: Readonly<Record<OperatorId, OperatorDef>> = Object.freeze({
  CROSSING: { label: 'Crossing', kind: 'cross' },
  CROSSING_UP: { label: 'Crossing Up', kind: 'cross' },
  CROSSING_DOWN: { label: 'Crossing Down', kind: 'cross' },
  GREATER_THAN: { label: 'Greater Than', kind: 'compare' },
  LESS_THAN: { label: 'Less Than', kind: 'compare' },
  ENTERING_CHANNEL: { label: 'Entering Channel', kind: 'channel' },
  EXITING_CHANNEL: { label: 'Exiting Channel', kind: 'channel' },
  INSIDE_CHANNEL: { label: 'Inside Channel', kind: 'channel' },
  OUTSIDE_CHANNEL: { label: 'Outside Channel', kind: 'channel' },
  MOVING_UP: { label: 'Moving Up', kind: 'moving' },
  MOVING_DOWN: { label: 'Moving Down', kind: 'moving' },
  MOVING_UP_PCT: { label: 'Moving Up %', kind: 'moving', percent: true },
  MOVING_DOWN_PCT: { label: 'Moving Down %', kind: 'moving', percent: true },
});

export const TRIGGERS: Readonly<Record<TriggerId, { label: string; help: string }>> = Object.freeze({
  ONCE: { label: 'Only once', help: 'Fires the first time the condition is met, then switches itself off.' },
  ONCE_PER_BAR: { label: 'Once per bar', help: 'Fires as soon as the condition is met, at most once in each bar.' },
  ONCE_PER_BAR_CLOSE: { label: 'Once per bar close', help: 'Checks only when a bar closes, so a wick that comes back does not count.' },
  ONCE_PER_MINUTE: { label: 'Once per minute', help: 'Fires whenever the condition is met, at most once a minute.' },
});

export const INTERVALS: readonly IntervalId[] = Object.freeze(['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w']);
export const INTERVAL_LABELS: Readonly<Record<IntervalId, string>> = Object.freeze({
  '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1h', '4h': '4h', '1d': '1D', '1w': '1W',
});

export const LIMITS = Object.freeze({
  maxConditions: 5,
  maxMessage: 500,
  maxNote: 200,
  maxBars: 500,
  defaultExpiryDays: 30,
  maxExpiryDays: 365,
  maxActivePerUser: 100,
});

export const DEFAULT_CHANNELS = Object.freeze({ app: true, toast: true, email: false });

/* ----------------------------- the shapes ----------------------------- */

/** A series as the server stores it: its id, its line, its parameters. */
export interface AlertSeries {
  id: SeriesId;
  output?: string;
  [param: string]: string | number | undefined;
}

export interface AlertCondition {
  left: AlertSeries;
  operator: OperatorId;
  rightKind?: 'VALUE' | 'SERIES' | null;
  value?: number;
  right?: AlertSeries;
  upper?: number;
  lower?: number;
  bars?: number;
}

/* ------------------------------ describing ----------------------------- */

/** 81930.5 → "81,930.5". Locale-free, so the app reads like the server. */
export function fmtNum(v: unknown): string {
  const x = Number(v);
  if (!Number.isFinite(x)) return '—';
  const neg = x < 0;
  const parts = Math.abs(x).toFixed(8).split('.');
  const int = (parts[0] ?? '0').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const dec = (parts[1] ?? '').replace(/0+$/, '');
  return `${neg ? '-' : ''}${int}${dec ? `.${dec}` : ''}`;
}

export function describeSeries(s: AlertSeries | undefined): string {
  const def = s ? SERIES[s.id] : undefined;
  if (!s || !def) return '?';
  const params = def.params.map((p) => fmtNum(s[p.key] === undefined ? p.default : s[p.key])).join(', ');
  let text = params ? `${def.short}(${params})` : def.short;
  if (def.outputs) text += ` ${def.outputs[String(s.output)] ?? Object.values(def.outputs)[0]}`;
  return text;
}

/** "Crossing 81,930" — the condition without its left-hand series. */
export function describeTest(c: AlertCondition): string {
  const op = OPERATORS[c.operator];
  if (!op) return '?';
  if (op.kind === 'channel') return `${op.label} ${fmtNum(c.lower)} to ${fmtNum(c.upper)}`;
  if (op.kind === 'moving') {
    const base = op.percent ? op.label.replace(/\s*%$/, '') : op.label;
    const bars = c.bars || 1;
    return `${base} ${fmtNum(c.value)}${op.percent ? '%' : ''} in ${bars} bar${bars === 1 ? '' : 's'}`;
  }
  const right = c.rightKind === 'SERIES' ? describeSeries(c.right) : fmtNum(c.value);
  return `${op.label} ${right}`;
}

export const describeCondition = (c: AlertCondition): string => `${describeSeries(c.left)} ${describeTest(c)}`;

export const describeConditions = (conditions: readonly AlertCondition[] | undefined): string =>
  (conditions ?? []).map(describeCondition).join(' and ');

/** The default notification text — "BTCUSD Crossing 81,930" / "Volume Crossing 405 on BTCUSD, 1D". */
export function defaultMessage({ symbol, conditions, interval }: {
  symbol: string;
  conditions: readonly AlertCondition[];
  interval: IntervalId;
}): string {
  const first = conditions[0];
  if (conditions.length === 1 && first && first.left?.id === 'PRICE') return `${symbol} ${describeTest(first)}`;
  return `${describeConditions(conditions)} on ${symbol}, ${INTERVAL_LABELS[interval] ?? interval}`;
}
