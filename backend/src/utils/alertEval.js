/**
 * alertEval — deciding whether an alert fires, given bars and a live price.
 *
 * Pure: the engine (services/alertEngine) loads candles and prices and keeps
 * the per-alert state between ticks; everything here is arithmetic, so
 * tests/alertEval.test.js can drive it bar by bar.
 *
 * Bars are ascending { t, open, high, low, close, volume } with numbers, `t`
 * the bar's open time in ms. The LAST bar is the one still forming; the
 * engine writes the live price into its close before calling.
 *
 * Two ways to evaluate, chosen by the trigger:
 *
 *   realtime (ONCE, ONCE_PER_BAR, ONCE_PER_MINUTE) — the forming bar's
 *     values, now. A crossing compares with the values seen at the previous
 *     evaluation (state.prev), so it fires on an actual cross after the alert
 *     was armed, never on the first look.
 *
 *   bar close (ONCE_PER_BAR_CLOSE) — once per newly closed bar, comparing
 *     that bar with the one before it. A bar that closed before the alert was
 *     armed is never evaluated.
 *
 * Indicator maths follows the usual definitions the app's chart draws, so
 * the alert fires on the same numbers the user sees.
 */
const { OPERATORS } = require('./alertSpec');

/* ------------------------------ indicators ---------------------------- */

const sma = (values, period) => {
  const out = new Array(values.length).fill(null);
  if (values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  out[period - 1] = sum / period;
  for (let i = period; i < values.length; i++) {
    sum += values[i] - values[i - period];
    out[i] = sum / period;
  }
  return out;
};

const ema = (values, period) => {
  const out = new Array(values.length).fill(null);
  if (values.length < period) return out;
  const k = 2 / (period + 1);
  let prev = 0;
  for (let i = 0; i < period; i++) prev += values[i];
  prev /= period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
};

const rsi = (closes, period) => {
  const out = new Array(closes.length).fill(null);
  if (closes.length <= period) return out;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff; else losses -= diff;
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + (diff > 0 ? diff : 0)) / period;
    avgLoss = (avgLoss * (period - 1) + (diff < 0 ? -diff : 0)) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
};

const macd = (closes, fast, slow, signalPeriod) => {
  const f = ema(closes, fast);
  const s = ema(closes, slow);
  const line = closes.map((_, i) => (f[i] != null && s[i] != null ? f[i] - s[i] : null));
  // The signal is an EMA of the MACD line where it exists, seeded from its
  // first `signalPeriod` real values — as the app's chart draws it. Reading
  // the warm-up bars as zeros (the old web chart's way) started the signal
  // 8 bars early and off by up to ~1.4 on a 100-price series, so a
  // signal / histogram alert fired on numbers the user never saw.
  const sig = new Array(closes.length).fill(null);
  const start = line.findIndex((v) => v != null);
  if (start >= 0) ema(line.slice(start), signalPeriod).forEach((v, j) => { sig[start + j] = v; });
  const hist = line.map((m, i) => (m != null && sig[i] != null ? m - sig[i] : null));
  return { macd: line, signal: sig, histogram: hist };
};

const bollinger = (closes, period, stddev) => {
  const middle = sma(closes, period);
  const upper = new Array(closes.length).fill(null);
  const lower = new Array(closes.length).fill(null);
  for (let i = period - 1; i < closes.length; i++) {
    const mean = middle[i];
    if (mean == null) continue;
    let variance = 0;
    for (let j = i - period + 1; j <= i; j++) variance += (closes[j] - mean) ** 2;
    const sd = Math.sqrt(variance / period);
    upper[i] = mean + stddev * sd;
    lower[i] = mean - stddev * sd;
  }
  return { upper, middle, lower };
};

const stochastic = (bars, kPeriod, dPeriod) => {
  const k = new Array(bars.length).fill(null);
  for (let i = kPeriod - 1; i < bars.length; i++) {
    let hh = -Infinity;
    let ll = Infinity;
    for (let j = i - kPeriod + 1; j <= i; j++) {
      if (bars[j].high > hh) hh = bars[j].high;
      if (bars[j].low < ll) ll = bars[j].low;
    }
    k[i] = hh === ll ? 50 : ((bars[i].close - ll) / (hh - ll)) * 100;
  }
  const d = sma(k.map((v) => (v == null ? 0 : v)), dPeriod);
  for (let i = 0; i < Math.min(d.length, kPeriod - 1 + dPeriod - 1); i++) d[i] = null;
  return { k, d };
};

const atr = (bars, period) => {
  const out = new Array(bars.length).fill(null);
  if (bars.length < period + 1) return out;
  const trs = bars.map((b, i) => (i === 0
    ? b.high - b.low
    : Math.max(b.high - b.low, Math.abs(b.high - bars[i - 1].close), Math.abs(b.low - bars[i - 1].close))));
  let prev = 0;
  for (let i = 0; i < period; i++) prev += trs[i];
  prev /= period;
  out[period - 1] = prev;
  for (let i = period; i < bars.length; i++) {
    prev = (prev * (period - 1) + trs[i]) / period;
    out[i] = prev;
  }
  return out;
};

const williamsR = (bars, period) => {
  const out = new Array(bars.length).fill(null);
  for (let i = period - 1; i < bars.length; i++) {
    let hh = -Infinity;
    let ll = Infinity;
    for (let j = i - period + 1; j <= i; j++) {
      if (bars[j].high > hh) hh = bars[j].high;
      if (bars[j].low < ll) ll = bars[j].low;
    }
    out[i] = hh === ll ? -50 : ((hh - bars[i].close) / (hh - ll)) * -100;
  }
  return out;
};

const cci = (bars, period) => {
  const out = new Array(bars.length).fill(null);
  const tps = bars.map((b) => (b.high + b.low + b.close) / 3);
  const smaTp = sma(tps, period);
  for (let i = period - 1; i < bars.length; i++) {
    const mean = smaTp[i];
    if (mean == null) continue;
    let dev = 0;
    for (let j = i - period + 1; j <= i; j++) dev += Math.abs(tps[j] - mean);
    const meanDev = dev / period;
    out[i] = meanDev === 0 ? 0 : (tps[i] - mean) / (0.015 * meanDev);
  }
  return out;
};

/** Session VWAP, reset at each UTC day (as the chart draws it). */
const vwap = (bars) => {
  const out = new Array(bars.length).fill(null);
  let pv = 0;
  let vol = 0;
  let day = null;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const d = Math.floor(b.t / 86400000);
    if (d !== day) { pv = 0; vol = 0; day = d; }
    const v = b.volume || 0;
    pv += ((b.high + b.low + b.close) / 3) * v;
    vol += v;
    out[i] = vol > 0 ? pv / vol : null;
  }
  return out;
};

/** One series ({ id, output?, …params }) over the bars, aligned to them. */
function seriesValues(series, bars) {
  const closes = bars.map((b) => b.close);
  switch (series.id) {
    case 'PRICE': return closes;
    case 'VOLUME': return bars.map((b) => b.volume || 0);
    case 'RSI': return rsi(closes, series.period);
    case 'EMA': return ema(closes, series.period);
    case 'SMA': return sma(closes, series.period);
    case 'MACD': return macd(closes, series.fast, series.slow, series.signal)[series.output || 'macd'];
    case 'BB': return bollinger(closes, series.period, series.stddev)[series.output || 'upper'];
    case 'STOCH': return stochastic(bars, series.kPeriod, series.dPeriod)[series.output || 'k'];
    case 'ATR': return atr(bars, series.period);
    case 'CCI': return cci(bars, series.period);
    case 'WR': return williamsR(bars, series.period);
    case 'VWAP': return vwap(bars);
    default: return bars.map(() => null);
  }
}

/** How many bars a series needs before its value is settled. */
function warmupOf(series, tfMs) {
  switch (series.id) {
    case 'PRICE':
    case 'VOLUME': return 2;
    case 'RSI':
    case 'EMA':
    case 'ATR': return series.period * 4 + 2;
    case 'SMA':
    case 'CCI':
    case 'WR': return series.period + 2;
    case 'MACD': return series.slow * 4 + series.signal + 2;
    case 'BB': return series.period + 2;
    case 'STOCH': return series.kPeriod + series.dPeriod + 2;
    case 'VWAP': return Math.ceil(86400000 / (tfMs || 60000)) + 2;
    default: return 2;
  }
}

/** Bars to load for a spec, capped so one alert cannot read the world. */
function lookbackFor(spec, tfMs) {
  let n = 3;
  for (const c of spec.conditions) {
    n = Math.max(n, warmupOf(c.left, tfMs));
    if (c.rightKind === 'SERIES' && c.right) n = Math.max(n, warmupOf(c.right, tfMs));
    if (OPERATORS[c.operator] && OPERATORS[c.operator].kind === 'moving') n = Math.max(n, (c.bars || 1) + 3);
  }
  return Math.min(n, 1500);
}

/**
 * True when the alert can be judged from the live price alone: price
 * against a fixed value, not on bar close, not over a number of bars.
 */
function priceOnly(spec) {
  if (spec.trigger === 'ONCE_PER_BAR_CLOSE') return false;
  return spec.conditions.every((c) => {
    const op = OPERATORS[c.operator];
    return c.left.id === 'PRICE' && c.rightKind !== 'SERIES' && op && op.kind !== 'moving';
  });
}

/* ------------------------------ operators ----------------------------- */

const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const inside = (v, c) => v >= c.lower && v <= c.upper;

/** Does the operator need the previous value (crossings, entering/exiting)? */
function needsPrev(c) {
  const op = OPERATORS[c.operator];
  return Boolean(op && (op.kind === 'cross' || c.operator === 'ENTERING_CHANNEL' || c.operator === 'EXITING_CHANNEL'));
}

/**
 * cur / prev: { l, r, back } — left value, right value (or fixed value),
 * and for Moving the left value `bars` bars ago.
 */
function holds(c, cur, prev) {
  if (!cur || !fin(cur.l)) return false;
  const op = OPERATORS[c.operator];
  if (!op) return false;
  if (op.kind === 'cross') {
    if (!prev || !fin(prev.l) || !fin(prev.r) || !fin(cur.r)) return false;
    const up = prev.l < prev.r && cur.l >= cur.r;
    const down = prev.l > prev.r && cur.l <= cur.r;
    if (c.operator === 'CROSSING_UP') return up;
    if (c.operator === 'CROSSING_DOWN') return down;
    return up || down;
  }
  if (op.kind === 'compare') {
    if (!fin(cur.r)) return false;
    return c.operator === 'GREATER_THAN' ? cur.l > cur.r : cur.l < cur.r;
  }
  if (op.kind === 'channel') {
    if (c.operator === 'INSIDE_CHANNEL') return inside(cur.l, c);
    if (c.operator === 'OUTSIDE_CHANNEL') return !inside(cur.l, c);
    if (!prev || !fin(prev.l)) return false;
    if (c.operator === 'ENTERING_CHANNEL') return !inside(prev.l, c) && inside(cur.l, c);
    return inside(prev.l, c) && !inside(cur.l, c);
  }
  // moving
  if (!fin(cur.back)) return false;
  const delta = cur.l - cur.back;
  switch (c.operator) {
    case 'MOVING_UP': return delta >= c.value;
    case 'MOVING_DOWN': return -delta >= c.value;
    case 'MOVING_UP_PCT': return cur.back > 0 && (delta / cur.back) * 100 >= c.value;
    case 'MOVING_DOWN_PCT': return cur.back > 0 && (-delta / cur.back) * 100 >= c.value;
    default: return false;
  }
}

/* ------------------------------ evaluation ---------------------------- */

function columnsFor(spec, bars) {
  return spec.conditions.map((c) => ({
    left: seriesValues(c.left, bars),
    right: c.rightKind === 'SERIES' && c.right ? seriesValues(c.right, bars) : null,
  }));
}

function valuesAt(c, col, i) {
  if (i < 0) return null;
  const l = col.left[i];
  const r = c.rightKind === 'SERIES' ? col.right[i] : c.value;
  const bars = c.bars || 1;
  const back = i - bars >= 0 ? col.left[i - bars] : null;
  return { l: fin(l) ? l : null, r: fin(r) ? r : null, back: fin(back) ? back : null };
}

/**
 * @param {object} input
 *   spec      { conditions, trigger }
 *   bars      ascending bars, last = forming (close = live price)
 *   tfMs      bar size in ms
 *   now       ms
 *   armedAt   ms — when the alert was created / last re-armed
 *   state     what the previous call returned (or {})
 * @returns {{ fired: boolean, barTime: number|null, value: number|null, state: object }}
 */
function evaluate({ spec, bars, tfMs, now, armedAt = 0, state = {} }) {
  const none = { fired: false, barTime: null, value: null, state };
  if (!spec || !Array.isArray(spec.conditions) || !spec.conditions.length || !bars || !bars.length) return none;
  const cols = columnsFor(spec, bars);

  if (spec.trigger === 'ONCE_PER_BAR_CLOSE') {
    const formingStart = Math.floor(now / tfMs) * tfMs;
    let ci = bars.length - 1;
    while (ci >= 0 && bars[ci].t >= formingStart) ci -= 1;
    if (ci < 1) return none;
    const closedT = bars[ci].t;
    if (state.lastClosedEval != null && closedT <= state.lastClosedEval) return none;
    const next = { ...state, lastClosedEval: closedT };
    const closedAfterArm = closedT + tfMs > armedAt;
    const alreadyFired = state.lastFiredBar != null && closedT <= state.lastFiredBar;
    if (!closedAfterArm || alreadyFired) return { ...none, state: next };
    const all = spec.conditions.every((c, k) => holds(c, valuesAt(c, cols[k], ci), valuesAt(c, cols[k], ci - 1)));
    if (!all) return { ...none, state: next };
    const v = valuesAt(spec.conditions[0], cols[0], ci);
    return {
      fired: true,
      barTime: closedT,
      value: v ? v.l : null,
      state: { ...next, lastFiredBar: closedT, lastFiredAt: now },
    };
  }

  const i = bars.length - 1;
  const cur = spec.conditions.map((c, k) => valuesAt(c, cols[k], i));
  const prev = Array.isArray(state.prev) ? state.prev : null;
  const all = spec.conditions.every((c, k) => holds(c, cur[k], prev ? prev[k] : null));
  const next = { ...state, prev: cur.map((v) => (v ? { l: v.l, r: v.r } : null)) };
  if (!all) return { ...none, state: next };

  const barStart = bars[i].t;
  if (spec.trigger === 'ONCE_PER_BAR' && state.lastFiredBar === barStart) return { ...none, state: next };
  if (spec.trigger === 'ONCE_PER_MINUTE' && state.lastFiredAt && now - state.lastFiredAt < 60000) {
    return { ...none, state: next };
  }
  return {
    fired: true,
    barTime: barStart,
    value: cur[0] ? cur[0].l : null,
    state: { ...next, lastFiredBar: barStart, lastFiredAt: now },
  };
}

/**
 * The bars an evaluation sees: stored candles (descending, string fields, as
 * candleService.getCandles returns them) → ascending numbers, with the
 * forming bar carrying the live price.
 */
function barsFromCandles(candlesDesc, { livePrice, now, tfMs }) {
  const asc = (candlesDesc || []).slice().reverse().map((c) => ({
    t: new Date(c.openTime).getTime(),
    open: Number(c.open),
    high: Number(c.high),
    low: Number(c.low),
    close: Number(c.close),
    volume: Number(c.volume) || 0,
  })).filter((b) => Number.isFinite(b.t) && Number.isFinite(b.close));
  const live = Number(livePrice);
  if (!Number.isFinite(live) || live <= 0) return asc;
  const formingStart = Math.floor(now / tfMs) * tfMs;
  const last = asc[asc.length - 1];
  if (last && last.t === formingStart) {
    last.close = live;
    if (live > last.high) last.high = live;
    if (live < last.low) last.low = live;
  } else if (!last || last.t < formingStart) {
    asc.push({ t: formingStart, open: live, high: live, low: live, close: live, volume: 0 });
  }
  return asc;
}

module.exports = {
  seriesValues,
  lookbackFor,
  priceOnly,
  needsPrev,
  holds,
  evaluate,
  barsFromCandles,
  _indicators: { sma, ema, rsi, macd, bollinger, stochastic, atr, williamsR, cci, vwap },
};
