/**
 * technicals.service — the Technical Analysis engine behind Signals & Research.
 *
 * For a symbol and a timeframe it reads the stored candles and returns:
 *
 *   oscillators   RSI(14), Stochastic %K(14,3), CCI(20), Williams %R(14),
 *                 MACD(12,26,9), Momentum(10) — each with its value and a
 *                 BUY / SELL / NEUTRAL reading
 *   movingAverages EMA and SMA 10 / 20 / 50 / 100 / 200 against the price
 *   summary       STRONG_BUY … STRONG_SELL from the votes above
 *   pivots        classic pivot point, R1–R3, S1–S3 from the last full candle
 *   setup         when the summary leans one way: side, entry (the live
 *                 price), stop-loss 1.5 × ATR(14) away and targets at 1R, 2R
 *                 and 3R — the levels a desk can publish as a signal as-is
 *
 * Pure maths on the candles; no writes. Used by the client's Signals page,
 * the admin's "fill from technicals" and anything else that wants a reading.
 */
const Instrument = require('../models/Instrument');
const { getCandles } = require('./candleService');
const { AppError } = require('../utils/errors');

const TIMEFRAMES = ['5m', '15m', '30m', '1h', '4h', '1d', '1w'];
const MIN_CANDLES = 60;

// ── indicator maths (oldest → newest arrays) ──
const last = (a) => (a.length ? a[a.length - 1] : null);

function sma(values, period) {
  if (values.length < period) return null;
  let s = 0;
  for (let i = values.length - period; i < values.length; i += 1) s += values[i];
  return s / period;
}

function emaSeries(values, period) {
  if (values.length < period) return [];
  const k = 2 / (period + 1);
  const out = [];
  let prev = 0;
  for (let i = 0; i < period; i += 1) prev += values[i];
  prev /= period;
  out.push(prev);
  for (let i = period; i < values.length; i += 1) {
    prev = values[i] * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}
const ema = (values, period) => last(emaSeries(values, period));

function rsi(closes, period = 14) {
  if (closes.length <= period) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i += 1) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gain += d; else loss -= d;
  }
  gain /= period;
  loss /= period;
  for (let i = period + 1; i < closes.length; i += 1) {
    const d = closes[i] - closes[i - 1];
    gain = (gain * (period - 1) + Math.max(d, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-d, 0)) / period;
  }
  if (loss === 0) return 100;
  return 100 - 100 / (1 + gain / loss);
}

function macd(closes, fast = 12, slow = 26, signal = 9) {
  const f = emaSeries(closes, fast);
  const s = emaSeries(closes, slow);
  if (!s.length) return null;
  const offset = f.length - s.length;
  const line = s.map((v, i) => f[i + offset] - v);
  const sig = emaSeries(line, signal);
  if (!sig.length) return null;
  const m = last(line);
  const sg = last(sig);
  return { macd: m, signal: sg, histogram: m - sg };
}

function stochastic(candles, kPeriod = 14, dPeriod = 3) {
  if (candles.length < kPeriod + dPeriod) return null;
  const ks = [];
  for (let end = candles.length - dPeriod; end < candles.length; end += 1) {
    const win = candles.slice(end - kPeriod + 1, end + 1);
    const hi = Math.max(...win.map((c) => c.high));
    const lo = Math.min(...win.map((c) => c.low));
    ks.push(hi === lo ? 50 : ((candles[end].close - lo) / (hi - lo)) * 100);
  }
  return { k: last(ks), d: ks.reduce((a, b) => a + b, 0) / ks.length };
}

function cci(candles, period = 20) {
  if (candles.length < period) return null;
  const tp = candles.slice(-period).map((c) => (c.high + c.low + c.close) / 3);
  const mean = tp.reduce((a, b) => a + b, 0) / period;
  const md = tp.reduce((a, b) => a + Math.abs(b - mean), 0) / period;
  return md === 0 ? 0 : (last(tp) - mean) / (0.015 * md);
}

function williamsR(candles, period = 14) {
  if (candles.length < period) return null;
  const win = candles.slice(-period);
  const hi = Math.max(...win.map((c) => c.high));
  const lo = Math.min(...win.map((c) => c.low));
  return hi === lo ? -50 : ((hi - last(candles).close) / (hi - lo)) * -100;
}

function atr(candles, period = 14) {
  if (candles.length <= period) return null;
  const trs = [];
  for (let i = 1; i < candles.length; i += 1) {
    const c = candles[i];
    const p = candles[i - 1].close;
    trs.push(Math.max(c.high - c.low, Math.abs(c.high - p), Math.abs(c.low - p)));
  }
  let a = trs.slice(0, period).reduce((x, y) => x + y, 0) / period;
  for (let i = period; i < trs.length; i += 1) a = (a * (period - 1) + trs[i]) / period;
  return a;
}

// ── readings ──
const BUY = 'BUY';
const SELL = 'SELL';
const NEUTRAL = 'NEUTRAL';

function rateScore(buy, sell, total) {
  if (!total) return NEUTRAL;
  const s = (buy - sell) / total;
  if (s >= 0.5) return 'STRONG_BUY';
  if (s >= 0.1) return BUY;
  if (s <= -0.5) return 'STRONG_SELL';
  if (s <= -0.1) return SELL;
  return NEUTRAL;
}

function tally(rows) {
  const buy = rows.filter((r) => r.action === BUY).length;
  const sell = rows.filter((r) => r.action === SELL).length;
  const neutral = rows.filter((r) => r.action === NEUTRAL).length;
  return { buy, sell, neutral, rating: rateScore(buy, sell, rows.length) };
}

const roundTo = (n, dp) => (n == null || !Number.isFinite(n) ? null : Number(n.toFixed(dp)));

/**
 * Analyse candles (oldest → newest, numbers) at a live price. Exported for tests.
 */
function analyse(candles, { price, precision = 2 } = {}) {
  const closes = candles.map((c) => c.close);
  const px = Number.isFinite(price) && price > 0 ? price : last(closes);
  const dp = Math.min(Math.max(Number(precision) || 2, 0), 8);

  const osc = [];
  const r = rsi(closes, 14);
  if (r != null) osc.push({ name: 'RSI (14)', value: r, action: r < 30 ? BUY : r > 70 ? SELL : NEUTRAL });
  const st = stochastic(candles, 14, 3);
  if (st) osc.push({ name: 'Stochastic %K (14, 3)', value: st.k, action: st.k < 20 ? BUY : st.k > 80 ? SELL : NEUTRAL });
  const cc = cci(candles, 20);
  if (cc != null) osc.push({ name: 'CCI (20)', value: cc, action: cc < -100 ? BUY : cc > 100 ? SELL : NEUTRAL });
  const wr = williamsR(candles, 14);
  if (wr != null) osc.push({ name: 'Williams %R (14)', value: wr, action: wr < -80 ? BUY : wr > -20 ? SELL : NEUTRAL });
  const m = macd(closes, 12, 26, 9);
  if (m) osc.push({ name: 'MACD (12, 26, 9)', value: m.macd, signal: m.signal, action: m.macd > m.signal ? BUY : m.macd < m.signal ? SELL : NEUTRAL });
  if (closes.length > 10) {
    const mom = px - closes[closes.length - 11];
    osc.push({ name: 'Momentum (10)', value: mom, action: mom > 0 ? BUY : mom < 0 ? SELL : NEUTRAL });
  }

  const mas = [];
  for (const p of [10, 20, 50, 100, 200]) {
    const e = ema(closes, p);
    if (e != null) mas.push({ name: `EMA (${p})`, value: e, action: px > e ? BUY : px < e ? SELL : NEUTRAL });
    const s = sma(closes, p);
    if (s != null) mas.push({ name: `SMA (${p})`, value: s, action: px > s ? BUY : px < s ? SELL : NEUTRAL });
  }

  const oT = tally(osc);
  const mT = tally(mas);
  const all = tally([...osc, ...mas]);

  // Classic pivots from the last COMPLETED candle (the newest is still forming).
  const prev = candles.length >= 2 ? candles[candles.length - 2] : null;
  let pivots = null;
  if (prev) {
    const P = (prev.high + prev.low + prev.close) / 3;
    const range = prev.high - prev.low;
    pivots = {
      pivot: roundTo(P, dp),
      r1: roundTo(2 * P - prev.low, dp), r2: roundTo(P + range, dp), r3: roundTo(prev.high + 2 * (P - prev.low), dp),
      s1: roundTo(2 * P - prev.high, dp), s2: roundTo(P - range, dp), s3: roundTo(prev.low - 2 * (prev.high - P), dp),
    };
  }

  const a = atr(candles, 14);
  let setup = null;
  if (a && a > 0 && all.rating !== NEUTRAL) {
    const side = all.rating.endsWith(BUY) ? BUY : SELL;
    const dir = side === BUY ? 1 : -1;
    const risk = 1.5 * a;
    setup = {
      side,
      entry: roundTo(px, dp),
      stopLoss: roundTo(px - dir * risk, dp),
      targets: [1, 2, 3].map((k) => roundTo(px + dir * risk * k, dp)),
      riskReward: '1:1 · 1:2 · 1:3',
      basis: `Stop 1.5 × ATR(14) = ${roundTo(risk, dp)}; targets at 1R, 2R, 3R`,
    };
  }

  // Index-scale oscillators (RSI, Stochastic, CCI, Williams %R) read in 2
  // decimals; price-scale values (MACD, Momentum, the averages) in the
  // instrument's own precision.
  const PRICE_SCALE = /^(MACD|Momentum|EMA|SMA)/;
  const fmt = (rows) => rows.map((x) => {
    const d = PRICE_SCALE.test(x.name) ? dp : 2;
    return { ...x, value: roundTo(x.value, d), ...(x.signal != null ? { signal: roundTo(x.signal, d) } : {}) };
  });
  return {
    price: roundTo(px, dp),
    summary: { rating: all.rating, buy: all.buy, sell: all.sell, neutral: all.neutral },
    oscillators: { ...oT, items: fmt(osc) },
    movingAverages: { ...mT, items: fmt(mas) },
    atr: roundTo(a, dp),
    pivots,
    setup,
  };
}

async function technicalsFor(symbol, timeframe = '1h') {
  const sym = String(symbol || '').toUpperCase().trim();
  if (!sym) throw new AppError('symbol required', 400, 'VALIDATION_ERROR');
  const tf = TIMEFRAMES.includes(timeframe) ? timeframe : '1h';
  const inst = await Instrument.findOne({ symbol: sym }).select('symbol name lastPrice pricePrecision category').lean();
  if (!inst) throw new AppError('Instrument not found', 404, 'INSTRUMENT_NOT_FOUND');

  const rows = (await getCandles(sym, tf, 400)).slice().reverse(); // → oldest first
  const candles = rows
    .map((c) => ({ time: c.openTime, open: Number(c.open), high: Number(c.high), low: Number(c.low), close: Number(c.close) }))
    .filter((c) => [c.open, c.high, c.low, c.close].every(Number.isFinite) && c.close > 0);
  const moving = candles.filter((c) => c.high !== c.low).length;
  const base = { symbol: inst.symbol, name: inst.name, category: inst.category, timeframe: tf, candles: candles.length, at: new Date() };
  if (candles.length < MIN_CANDLES || moving < MIN_CANDLES / 2) {
    return { ...base, insufficient: true, message: `Not enough ${tf} price history for ${inst.symbol} yet — try another timeframe.` };
  }
  return { ...base, insufficient: false, ...analyse(candles, { price: Number(inst.lastPrice), precision: inst.pricePrecision }) };
}

module.exports = { technicalsFor, analyse, TIMEFRAMES, _maths: { sma, ema, rsi, macd, stochastic, cci, williamsR, atr } };
