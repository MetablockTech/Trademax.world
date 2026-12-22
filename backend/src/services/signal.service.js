/**
 * signal.service — publish, edit, close and follow research signals.
 *
 *   validateLevels   the levels must make sense for the side: a BUY has its
 *                    stop below the entry and its targets above, ascending
 *                    (a SELL the mirror). Refused, never re-ordered.
 *   createSignal / updateSignal / closeSignal
 *   listForClient    the broker's signals with the live price and the move
 *                    since entry, so the client page needs no second call
 *   trackSignals     worker step: target / stop / expiry against live prices
 *
 * The HTTP layer (signalController) does the role checks and the audit log.
 */
const Signal = require('../models/Signal');
const Instrument = require('../models/Instrument');
const { AppError } = require('../utils/errors');

const MAX_TARGETS = 3;
const NOTE_MAX = 1000;
const TIMEFRAMES = ['5m', '15m', '30m', '1h', '4h', '1d', '1w'];

const num = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));

function validateLevels({ side, entry, stopLoss, targets }) {
  if (!['BUY', 'SELL'].includes(side)) throw new AppError('Side must be BUY or SELL.', 400, 'VALIDATION_ERROR');
  const e = num(entry);
  const sl = num(stopLoss);
  if (!(e > 0)) throw new AppError('Enter an entry price above zero.', 400, 'VALIDATION_ERROR');
  if (!(sl > 0)) throw new AppError('Enter a stop-loss above zero.', 400, 'VALIDATION_ERROR');
  const ts = (Array.isArray(targets) ? targets : [targets])
    .filter((t) => t !== null && t !== undefined && t !== '')
    .map(num);
  if (!ts.length) throw new AppError('Enter at least one target.', 400, 'VALIDATION_ERROR');
  if (ts.length > MAX_TARGETS) throw new AppError(`At most ${MAX_TARGETS} targets.`, 400, 'VALIDATION_ERROR');
  if (ts.some((t) => !(t > 0))) throw new AppError('Every target must be a price above zero.', 400, 'VALIDATION_ERROR');
  if (side === 'BUY') {
    if (!(sl < e)) throw new AppError('For a BUY the stop-loss must be below the entry.', 400, 'VALIDATION_ERROR');
    if (ts.some((t) => !(t > e))) throw new AppError('For a BUY every target must be above the entry.', 400, 'VALIDATION_ERROR');
    for (let i = 1; i < ts.length; i += 1) if (!(ts[i] > ts[i - 1])) throw new AppError('Targets must go up: T1 < T2 < T3.', 400, 'VALIDATION_ERROR');
  } else {
    if (!(sl > e)) throw new AppError('For a SELL the stop-loss must be above the entry.', 400, 'VALIDATION_ERROR');
    if (ts.some((t) => !(t < e))) throw new AppError('For a SELL every target must be below the entry.', 400, 'VALIDATION_ERROR');
    for (let i = 1; i < ts.length; i += 1) if (!(ts[i] < ts[i - 1])) throw new AppError('Targets must go down: T1 > T2 > T3.', 400, 'VALIDATION_ERROR');
  }
  return { entry: e, stopLoss: sl, targets: ts };
}

function _expiry(body) {
  if (body.expiresAt) {
    const d = new Date(body.expiresAt);
    if (Number.isNaN(d.getTime())) throw new AppError('Expiry is not a valid date.', 400, 'VALIDATION_ERROR');
    if (d.getTime() <= Date.now()) throw new AppError('Expiry must be in the future.', 400, 'VALIDATION_ERROR');
    return d;
  }
  const h = Number(body.validForHours);
  if (Number.isFinite(h) && h > 0) return new Date(Date.now() + Math.min(h, 24 * 90) * 3600 * 1000);
  return null;
}

async function createSignal(body, actor) {
  const b = body || {};
  const symbol = String(b.symbol || '').toUpperCase().trim();
  if (!symbol) throw new AppError('Pick a symbol.', 400, 'VALIDATION_ERROR');
  const inst = await Instrument.findOne({ symbol }).select('symbol name lastPrice').lean();
  if (!inst) throw new AppError(`${symbol} is not an instrument on this platform.`, 400, 'INSTRUMENT_NOT_FOUND');
  const side = String(b.side || '').toUpperCase();
  const levels = validateLevels({ side, entry: b.entry, stopLoss: b.stopLoss, targets: b.targets });
  const note = String(b.note || '').trim();
  if (note.length > NOTE_MAX) throw new AppError(`Keep the note under ${NOTE_MAX} characters.`, 400, 'VALIDATION_ERROR');
  const timeframe = TIMEFRAMES.includes(b.timeframe) ? b.timeframe : '1h';
  const source = b.source === 'TECHNICAL' ? 'TECHNICAL' : 'MANUAL';
  return Signal.create({
    symbol,
    instrumentName: inst.name || null,
    side,
    ...levels,
    timeframe,
    note,
    source,
    technicals: source === 'TECHNICAL' && b.technicals && typeof b.technicals === 'object'
      ? { rating: b.technicals.rating || null, oscillators: b.technicals.oscillators || null, movingAverages: b.technicals.movingAverages || null }
      : null,
    priceAtPublish: Number(inst.lastPrice) || null,
    expiresAt: _expiry(b),
    createdBy: actor ? actor.id : null,
    createdByName: actor ? actor.name : null,
  });
}

async function updateSignal(id, body) {
  const sig = await Signal.findById(id);
  if (!sig) throw new AppError('Signal not found', 404, 'SIGNAL_NOT_FOUND');
  if (sig.status !== 'ACTIVE') throw new AppError('Only an active signal can be edited.', 409, 'SIGNAL_NOT_ACTIVE');
  const b = body || {};
  const levels = validateLevels({
    side: sig.side,
    entry: b.entry !== undefined ? b.entry : sig.entry,
    stopLoss: b.stopLoss !== undefined ? b.stopLoss : sig.stopLoss,
    targets: b.targets !== undefined ? b.targets : sig.targets,
  });
  if (levels.targets.length < sig.targetsHit) {
    throw new AppError(`${sig.targetsHit} target(s) are already reached — keep at least that many.`, 400, 'VALIDATION_ERROR');
  }
  Object.assign(sig, levels);
  if (b.note !== undefined) {
    const note = String(b.note || '').trim();
    if (note.length > NOTE_MAX) throw new AppError(`Keep the note under ${NOTE_MAX} characters.`, 400, 'VALIDATION_ERROR');
    sig.note = note;
  }
  if (b.expiresAt !== undefined || b.validForHours !== undefined) sig.expiresAt = b.expiresAt === null ? null : _expiry(b);
  await sig.save();
  return sig;
}

async function closeSignal(id, { status = 'CLOSED', note } = {}) {
  if (!['CLOSED', 'CANCELLED'].includes(status)) throw new AppError('Close as CLOSED or CANCELLED.', 400, 'VALIDATION_ERROR');
  const sig = await Signal.findById(id);
  if (!sig) throw new AppError('Signal not found', 404, 'SIGNAL_NOT_FOUND');
  if (sig.status !== 'ACTIVE') throw new AppError('This signal is already closed.', 409, 'SIGNAL_NOT_ACTIVE');
  const inst = await Instrument.findOne({ symbol: sig.symbol }).select('lastPrice').lean();
  sig.status = status;
  sig.closedAt = new Date();
  sig.closePrice = inst && Number(inst.lastPrice) > 0 ? Number(inst.lastPrice) : null;
  sig.closeNote = note ? String(note).trim().slice(0, 300) : null;
  await sig.save();
  return sig;
}

/** Move since entry, in % — positive when the call is working. */
function movePct(sig, price) {
  if (!(price > 0) || !(sig.entry > 0)) return null;
  const raw = ((price - sig.entry) / sig.entry) * 100;
  return Number((sig.side === 'BUY' ? raw : -raw).toFixed(2));
}

async function decorate(rows) {
  const symbols = [...new Set(rows.map((r) => r.symbol))];
  const insts = await Instrument.find({ symbol: { $in: symbols } }).select('symbol lastPrice pricePrecision').lean();
  const map = new Map(insts.map((i) => [i.symbol, i]));
  return rows.map((r) => {
    const inst = map.get(r.symbol);
    const live = inst && Number(inst.lastPrice) > 0 ? Number(inst.lastPrice) : null;
    const ref = r.status === 'ACTIVE' ? live : (r.closePrice || live);
    return {
      ...r,
      precision: inst ? inst.pricePrecision : 2,
      livePrice: live,
      movePct: movePct(r, ref),
    };
  });
}

async function list({ status = 'active', symbol, limit = 100, page = 1 } = {}) {
  const filter = {};
  if (status === 'active') filter.status = 'ACTIVE';
  else if (status === 'closed') filter.status = { $ne: 'ACTIVE' };
  if (symbol) filter.symbol = String(symbol).toUpperCase().trim();
  const lim = Math.min(Math.max(Number(limit) || 100, 1), 200);
  const skip = (Math.max(Number(page) || 1, 1) - 1) * lim;
  const [rows, total] = await Promise.all([
    Signal.find(filter).sort({ status: 1, createdAt: -1 }).skip(skip).limit(lim).lean(),
    Signal.countDocuments(filter),
  ]);
  return { items: await decorate(rows), total };
}

/** Hit-rate over closed calls, for the page header. */
async function stats() {
  const rows = await Signal.aggregate([
    { $match: { status: { $in: ['TARGET_HIT', 'SL_HIT', 'CLOSED', 'EXPIRED'] } } },
    { $group: { _id: '$status', n: { $sum: 1 }, withTarget: { $sum: { $cond: [{ $gt: ['$targetsHit', 0] }, 1, 0] } } } },
  ]);
  const active = await Signal.countDocuments({ status: 'ACTIVE' });
  let closed = 0;
  let wins = 0;
  for (const r of rows) {
    closed += r.n;
    wins += r._id === 'TARGET_HIT' ? r.n : r.withTarget;
  }
  return { active, closed, wins, hitRate: closed ? Math.round((wins / closed) * 100) : null };
}

/**
 * Worker step: every ACTIVE signal against its live price. Runs outside any
 * request, so it sees every broker's signals (no tenant filter applies).
 */
let _lastTrack = 0;
async function trackSignals({ now = Date.now(), force = false, priceOf } = {}) {
  if (!force && now - _lastTrack < 10_000) return { updated: 0 };
  _lastTrack = now;
  const active = await Signal.find({ status: 'ACTIVE' }).setOptions({ tenant: false }).limit(2000);
  if (!active.length) return { updated: 0 };

  let prices = priceOf;
  if (!prices) {
    const insts = await Instrument.find({ symbol: { $in: [...new Set(active.map((s) => s.symbol))] } })
      .select('symbol lastPrice').lean();
    const m = new Map(insts.map((i) => [i.symbol, Number(i.lastPrice)]));
    prices = (sym) => m.get(sym);
  }

  let updated = 0;
  for (const sig of active) {
    const px = prices(sig.symbol);
    let changed = false;
    if (sig.expiresAt && sig.expiresAt.getTime() <= now) {
      sig.status = 'EXPIRED';
      sig.closedAt = new Date(now);
      sig.closePrice = px > 0 ? px : null;
      changed = true;
    } else if (px > 0) {
      const up = sig.side === 'BUY';
      const stopHit = up ? px <= sig.stopLoss : px >= sig.stopLoss;
      if (stopHit) {
        sig.status = 'SL_HIT';
        sig.closedAt = new Date(now);
        sig.closePrice = px;
        changed = true;
      } else {
        while (sig.targetsHit < sig.targets.length) {
          const t = sig.targets[sig.targetsHit];
          if (up ? px >= t : px <= t) {
            sig.targetsHit += 1;
            sig.lastTargetHitAt = new Date(now);
            changed = true;
          } else break;
        }
        if (sig.targetsHit >= sig.targets.length) {
          sig.status = 'TARGET_HIT';
          sig.closedAt = new Date(now);
          sig.closePrice = px;
          changed = true;
        }
      }
    }
    if (changed) {
      await sig.save();
      updated += 1;
    }
  }
  return { updated };
}

module.exports = {
  validateLevels, createSignal, updateSignal, closeSignal, list, stats, trackSignals, movePct, TIMEFRAMES,
};
