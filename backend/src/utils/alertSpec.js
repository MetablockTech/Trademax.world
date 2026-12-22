/**
 * alertSpec — what an alert IS, independent of how it is evaluated.
 *
 *   SERIES       what can be watched: Price, Volume and the chart's
 *                indicators (RSI, EMA, MACD, Bollinger…), with their
 *                parameters and, for multi-line indicators, which line.
 *   OPERATORS    how two things are compared: Crossing (up/down), Greater /
 *                Less Than, the four Channel tests and Moving Up/Down.
 *   TRIGGERS     how often a true condition may fire: Only once, Once per
 *                bar, Once per bar close, Once per minute.
 *   INTERVALS    the bar size indicators and "per bar" are measured on.
 *
 *   normalizeAlertInput   a request body → the stored spec, or a 400 with
 *                         a sentence the user can act on. Accepts the old
 *                         { direction, targetPrice } shape too, so older
 *                         clients keep creating alerts.
 *   describe*             the spec in words ("RSI(14) Crossing Up 30"),
 *                         used as the summary and the default message.
 *
 * Pure: no models, no I/O. The mobile app keeps its own copy
 * (mobile/src/utils/alertSpec.ts), pinned by its own tests.
 */

const SERIES = Object.freeze({
  PRICE: { label: 'Price', short: 'Price', params: [] },
  VOLUME: { label: 'Volume', short: 'Volume', params: [] },
  RSI: { label: 'RSI', short: 'RSI', params: [{ key: 'period', label: 'Length', default: 14, min: 2, max: 200, integer: true }] },
  EMA: { label: 'EMA', short: 'EMA', params: [{ key: 'period', label: 'Length', default: 20, min: 1, max: 400, integer: true }] },
  SMA: { label: 'SMA', short: 'SMA', params: [{ key: 'period', label: 'Length', default: 20, min: 1, max: 400, integer: true }] },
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
      { key: 'period', label: 'Length', default: 20, min: 2, max: 400, integer: true },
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
  ATR: { label: 'ATR', short: 'ATR', params: [{ key: 'period', label: 'Length', default: 14, min: 1, max: 200, integer: true }] },
  CCI: { label: 'CCI', short: 'CCI', params: [{ key: 'period', label: 'Length', default: 20, min: 2, max: 200, integer: true }] },
  WR: { label: 'Williams %R', short: '%R', params: [{ key: 'period', label: 'Length', default: 14, min: 2, max: 200, integer: true }] },
  VWAP: { label: 'VWAP', short: 'VWAP', params: [] },
});

/**
 * kind:
 *   cross    needs the previous value as well as the current one
 *   compare  current value only
 *   channel  a lower and an upper bound instead of a right-hand side
 *   moving   a change of `value` (or `value`%) within `bars` bars
 */
const OPERATORS = Object.freeze({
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

const TRIGGERS = Object.freeze({
  ONCE: { label: 'Only once', help: 'Fires the first time the condition is met, then switches itself off.' },
  ONCE_PER_BAR: { label: 'Once per bar', help: 'Fires as soon as the condition is met, at most once in each bar.' },
  ONCE_PER_BAR_CLOSE: { label: 'Once per bar close', help: 'Checks only when a bar closes, so a wick that comes back does not count.' },
  ONCE_PER_MINUTE: { label: 'Once per minute', help: 'Fires whenever the condition is met, at most once a minute.' },
});

const INTERVALS = Object.freeze(['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w']);
const INTERVAL_LABELS = Object.freeze({
  '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1h', '4h': '4h', '1d': '1D', '1w': '1W',
});
const INTERVAL_MS = Object.freeze({
  '1m': 60000, '5m': 300000, '15m': 900000, '30m': 1800000,
  '1h': 3600000, '4h': 14400000, '1d': 86400000, '1w': 604800000,
});

const LIMITS = Object.freeze({
  maxConditions: 5,
  maxMessage: 500,
  maxNote: 200,
  maxBars: 500,
  defaultExpiryDays: 30,
  maxExpiryDays: 365,
  maxActivePerUser: 100,
});

const DEFAULT_CHANNELS = Object.freeze({ app: true, toast: true, email: false });

/* ------------------------------ helpers ------------------------------ */

const specError = (message) => {
  const err = new Error(message);
  err.status = 400;
  err.code = 'ALERT_INVALID';
  return err;
};

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** A number from a body field: "81,930.5" and 81930.5 both work; '' → undefined. */
const toNum = (v) => {
  if (v === undefined || v === null || v === '') return undefined;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : NaN;
};

/** 81930.5 → "81,930.5". Locale-free, so server and browser agree. */
const fmtNum = (v) => {
  const x = Number(v);
  if (!Number.isFinite(x)) return '—';
  const neg = x < 0;
  const parts = Math.abs(x).toFixed(8).split('.');
  const int = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const dec = (parts[1] || '').replace(/0+$/, '');
  return `${neg ? '-' : ''}${int}${dec ? `.${dec}` : ''}`;
};

/* --------------------------- normalisation -------------------------- */

function normalizeSeries(raw, where) {
  const src = raw && typeof raw === 'object' ? raw : { id: raw };
  const id = String(src.id || '').toUpperCase();
  const def = SERIES[id];
  if (!def) throw specError(`${where}: "${src.id || ''}" is not something an alert can watch.`);
  const out = { id };
  if (def.outputs) {
    const keys = Object.keys(def.outputs);
    const output = src.output ? String(src.output) : keys[0];
    if (!keys.includes(output)) throw specError(`${where}: ${def.label} has no "${output}" line.`);
    out.output = output;
  }
  for (const p of def.params) {
    const given = toNum(src[p.key]);
    const v = given === undefined ? p.default : given;
    if (!isNum(v) || v < p.min || v > p.max) {
      throw specError(`${where}: ${def.label} ${p.label} must be between ${p.min} and ${p.max}.`);
    }
    out[p.key] = p.integer ? Math.round(v) : v;
  }
  if (id === 'MACD' && out.fast >= out.slow) throw specError(`${where}: MACD Fast must be shorter than Slow.`);
  return out;
}

const sameSeries = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function normalizeCondition(raw, index) {
  const where = `Condition ${index + 1}`;
  if (!raw || typeof raw !== 'object') throw specError(`${where} is empty.`);
  const left = normalizeSeries(raw.left === undefined ? { id: 'PRICE' } : raw.left, where);
  const operator = String(raw.operator || '').toUpperCase();
  const op = OPERATORS[operator];
  if (!op) throw specError(`${where}: pick how to compare (Crossing, Greater Than…).`);
  const c = { left, operator };

  if (op.kind === 'cross' || op.kind === 'compare') {
    const rightKind = String(raw.rightKind || 'VALUE').toUpperCase();
    if (rightKind === 'SERIES') {
      const right = normalizeSeries(raw.right, where);
      if (sameSeries(left, right)) throw specError(`${where} compares ${describeSeries(left)} with itself.`);
      c.rightKind = 'SERIES';
      c.right = right;
    } else {
      const value = toNum(raw.value);
      if (!isNum(value)) throw specError(`${where}: enter the value to compare with.`);
      c.rightKind = 'VALUE';
      c.value = value;
    }
  } else if (op.kind === 'channel') {
    let upper = toNum(raw.upper);
    let lower = toNum(raw.lower);
    if (!isNum(upper) || !isNum(lower)) throw specError(`${where}: enter both channel bounds.`);
    if (upper === lower) throw specError(`${where}: the channel bounds must differ.`);
    if (upper < lower) [upper, lower] = [lower, upper];
    c.upper = upper;
    c.lower = lower;
  } else {
    const value = toNum(raw.value);
    if (!isNum(value) || value <= 0) throw specError(`${where}: enter how far it must move (above zero).`);
    const bars = raw.bars === undefined || raw.bars === '' ? 1 : Math.round(Number(raw.bars));
    if (!Number.isFinite(bars) || bars < 1 || bars > LIMITS.maxBars) {
      throw specError(`${where}: bars must be between 1 and ${LIMITS.maxBars}.`);
    }
    c.value = value;
    c.bars = bars;
  }
  return c;
}

/** The old { direction, targetPrice } alert as conditions. */
function legacyConditions(direction, targetPrice) {
  const value = toNum(targetPrice);
  if (!isNum(value)) return null;
  const dir = String(direction || '').toUpperCase();
  if (dir !== 'ABOVE' && dir !== 'BELOW') return null;
  return [{
    left: { id: 'PRICE' },
    operator: dir === 'ABOVE' ? 'GREATER_THAN' : 'LESS_THAN',
    rightKind: 'VALUE',
    value,
  }];
}

/**
 * A request body → the fields stored on the alert. Throws a 400-shaped
 * Error (err.status, err.code) with a message meant for the user.
 */
function normalizeAlertInput(body, { now = Date.now() } = {}) {
  const b = body && typeof body === 'object' ? body : {};
  const isLegacy = !Array.isArray(b.conditions) && b.direction !== undefined;

  let rawConditions = b.conditions;
  if (isLegacy) {
    rawConditions = legacyConditions(b.direction, b.targetPrice);
    if (!rawConditions) throw specError('symbol, direction and targetPrice are required.');
  }
  if (!Array.isArray(rawConditions) || rawConditions.length === 0) throw specError('Add at least one condition.');
  if (rawConditions.length > LIMITS.maxConditions) throw specError(`An alert can have at most ${LIMITS.maxConditions} conditions.`);
  const conditions = rawConditions.map(normalizeCondition);

  const interval = String(b.interval || '1m').toLowerCase();
  if (!INTERVALS.includes(interval)) throw specError(`Interval must be one of ${INTERVALS.join(', ')}.`);

  let trigger = b.trigger ? String(b.trigger).toUpperCase() : null;
  if (!trigger) trigger = isLegacy && b.repeatable ? 'ONCE_PER_MINUTE' : 'ONCE';
  if (!TRIGGERS[trigger]) throw specError('Pick how often the alert may fire.');

  let expiresAt;
  if (b.expiresAt === null || b.expiresAt === 'never' || (isLegacy && b.expiresAt === undefined)) {
    expiresAt = null;
  } else if (b.expiresAt === undefined || b.expiresAt === '') {
    expiresAt = new Date(now + LIMITS.defaultExpiryDays * 86400000);
  } else {
    const d = new Date(b.expiresAt);
    if (Number.isNaN(d.getTime())) throw specError('Expiration is not a valid date.');
    if (d.getTime() <= now + 60000) throw specError('Expiration must be in the future.');
    if (d.getTime() > now + LIMITS.maxExpiryDays * 86400000) throw specError(`Expiration can be at most ${LIMITS.maxExpiryDays} days away.`);
    expiresAt = d;
  }

  const message = typeof b.message === 'string' ? b.message.trim() : '';
  if (message.length > LIMITS.maxMessage) throw specError(`Message can be at most ${LIMITS.maxMessage} characters.`);

  const rawCh = b.channels && typeof b.channels === 'object' ? b.channels : null;
  const channels = rawCh
    ? {
        app: rawCh.app === undefined ? DEFAULT_CHANNELS.app : rawCh.app === true,
        toast: rawCh.toast === undefined ? DEFAULT_CHANNELS.toast : rawCh.toast === true,
        email: rawCh.email === true,
      }
    : isLegacy
      ? { app: true, toast: true, email: true }
      : { ...DEFAULT_CHANNELS };
  if (!channels.app && !channels.toast && !channels.email) throw specError('Pick at least one way to be notified.');

  const note = typeof b.note === 'string' ? b.note.trim().slice(0, LIMITS.maxNote) : '';

  return { conditions, interval, trigger, expiresAt, message: message || null, channels, note: note || null };
}

/* ----------------------------- describing ---------------------------- */

function describeSeries(s) {
  const def = SERIES[s && s.id];
  if (!def) return '?';
  const params = def.params.map((p) => fmtNum(s[p.key] === undefined ? p.default : s[p.key])).join(', ');
  let text = params ? `${def.short}(${params})` : def.short;
  if (def.outputs) text += ` ${def.outputs[s.output] || Object.values(def.outputs)[0]}`;
  return text;
}

/** "Crossing 81,930" — the condition without its left-hand series. */
function describeTest(c) {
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

/** "RSI(14) Crossing Up 30" */
const describeCondition = (c) => `${describeSeries(c.left)} ${describeTest(c)}`;

/** All conditions, as the alert's summary. */
const describeConditions = (conditions) => (conditions || []).map(describeCondition).join(' and ');

/**
 * The default notification text, the way the screenshots read:
 *   one price condition    → "BTCUSD Crossing 81,930"
 *   anything else          → "Volume Crossing 405 on BTCUSD, 1D"
 */
function defaultMessage({ symbol, conditions, interval }) {
  const conds = conditions || [];
  if (conds.length === 1 && conds[0].left && conds[0].left.id === 'PRICE') {
    return `${symbol} ${describeTest(conds[0])}`;
  }
  return `${describeConditions(conds)} on ${symbol}, ${INTERVAL_LABELS[interval] || interval}`;
}

/** {{ticker}} {{close}} {{price}} {{interval}} {{time}} in a user's message. */
function renderMessage(template, ctx) {
  const map = {
    ticker: ctx.symbol || '',
    close: ctx.price === undefined ? '' : fmtNum(ctx.price),
    price: ctx.price === undefined ? '' : fmtNum(ctx.price),
    interval: INTERVAL_LABELS[ctx.interval] || ctx.interval || '',
    time: ctx.time ? new Date(ctx.time).toISOString() : '',
  };
  return String(template || '').replace(/\{\{\s*(ticker|close|price|interval|time)\s*\}\}/gi, (_, k) => map[k.toLowerCase()]);
}

/**
 * The spec of a stored alert. Alerts created before conditions existed carry
 * only direction/targetPrice/repeatable; they evaluate through the same path.
 */
function specOf(alert) {
  if (alert && Array.isArray(alert.conditions) && alert.conditions.length) {
    return {
      conditions: alert.conditions,
      interval: alert.interval || '1m',
      trigger: alert.trigger || 'ONCE',
      channels: alert.channels || { ...DEFAULT_CHANNELS },
    };
  }
  return {
    conditions: legacyConditions(alert && alert.direction, alert && alert.targetPrice) || [],
    interval: '1m',
    trigger: alert && alert.repeatable ? 'ONCE_PER_MINUTE' : 'ONCE',
    channels: { app: true, toast: true, email: true },
  };
}

/**
 * direction/targetPrice for a new alert, so clients that only know the old
 * shape still list it sensibly. Only a single price-vs-value test has one.
 */
function compatFields(conditions, livePrice) {
  if (!conditions || conditions.length !== 1) return { direction: null, targetPrice: null };
  const c = conditions[0];
  if (!c.left || c.left.id !== 'PRICE' || c.rightKind !== 'VALUE') return { direction: null, targetPrice: null };
  let direction = null;
  if (c.operator === 'GREATER_THAN' || c.operator === 'CROSSING_UP') direction = 'ABOVE';
  else if (c.operator === 'LESS_THAN' || c.operator === 'CROSSING_DOWN') direction = 'BELOW';
  else if (c.operator === 'CROSSING') {
    const live = Number(livePrice);
    direction = Number.isFinite(live) && live > 0 && c.value < live ? 'BELOW' : 'ABOVE';
  }
  return direction ? { direction, targetPrice: String(c.value) } : { direction: null, targetPrice: null };
}

module.exports = {
  SERIES,
  OPERATORS,
  TRIGGERS,
  INTERVALS,
  INTERVAL_LABELS,
  INTERVAL_MS,
  LIMITS,
  DEFAULT_CHANNELS,
  fmtNum,
  toNum,
  normalizeSeries,
  normalizeCondition,
  normalizeAlertInput,
  legacyConditions,
  describeSeries,
  describeTest,
  describeCondition,
  describeConditions,
  defaultMessage,
  renderMessage,
  specOf,
  compatFields,
};
