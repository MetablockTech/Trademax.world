/**
 * /api/reports/alerts — a user's alerts.
 *
 *   GET    /alerts                 ?symbol=&active=true|false
 *   POST   /alerts                 create (new spec, or the old direction/targetPrice)
 *   PUT    /alerts/:id             replace the spec; re-arms the alert
 *   PUT    /alerts/:id/toggle      pause / resume
 *   DELETE /alerts/:id
 *
 * The body's shape and its validation live in utils/alertSpec; evaluation in
 * services/alertEngine. Every response row carries `conditions` (derived for
 * alerts created before conditions existed) and `summary`, so a client never
 * needs to know there were two shapes.
 */
const PriceAlert = require('../models/PriceAlert');
const Instrument = require('../models/Instrument');
const { sendSuccess, asyncHandler, AppError } = require('../utils/errors');
const spec = require('../utils/alertSpec');
const alertEngine = require('../services/alertEngine');

const toAppError = (e) => (e && e.code === 'ALERT_INVALID' ? new AppError(e.message, 400, 'ALERT_INVALID') : e);

/** A stored alert as clients read it. */
function present(doc) {
  const a = doc && typeof doc.toObject === 'function' ? doc.toObject() : doc;
  const s = spec.specOf(a);
  return {
    ...a,
    conditions: s.conditions,
    interval: s.interval,
    trigger: s.trigger,
    channels: s.channels,
    expiresAt: a.expiresAt || null,
    summary: a.summary || spec.describeConditions(s.conditions),
    defaultMessage: spec.defaultMessage({ symbol: a.symbol, conditions: s.conditions, interval: s.interval }),
    status: a.isActive ? 'ACTIVE' : a.expiredAt ? 'EXPIRED' : a.triggeredAt && s.trigger === 'ONCE' ? 'TRIGGERED' : 'PAUSED',
  };
}

async function activeInstrument(symbol) {
  if (!symbol || typeof symbol !== 'string') throw new AppError('symbol required', 400);
  const inst = await Instrument.findOne({ symbol: symbol.toUpperCase(), isActive: true }).select('symbol lastPrice').lean();
  if (!inst) throw new AppError('Instrument not found', 404);
  return inst;
}

async function assertUnderCap(userId, exceptId = null) {
  const filter = { userId, isActive: true };
  if (exceptId) filter._id = { $ne: exceptId };
  const n = await PriceAlert.countDocuments(filter);
  if (n >= spec.LIMITS.maxActivePerUser) {
    throw new AppError(
      `You can have up to ${spec.LIMITS.maxActivePerUser} active alerts. Pause or delete one first.`,
      400,
      'ALERT_LIMIT'
    );
  }
}

/** The fields create and update both write. */
function fieldsFrom(normalized, inst, now) {
  const compat = spec.compatFields(normalized.conditions, inst.lastPrice);
  return {
    symbol: inst.symbol,
    conditions: normalized.conditions,
    interval: normalized.interval,
    trigger: normalized.trigger,
    expiresAt: normalized.expiresAt,
    message: normalized.message,
    channels: normalized.channels,
    note: normalized.note,
    summary: spec.describeConditions(normalized.conditions),
    direction: compat.direction,
    targetPrice: compat.targetPrice,
    repeatable: normalized.trigger !== 'ONCE',
    armedAt: new Date(now),
    isActive: true,
    triggeredAt: null,
    triggeredPrice: null,
    lastFiredBarTime: null,
    expiredAt: null,
  };
}

const list = asyncHandler(async (req, res) => {
  const filter = { userId: req.userId };
  if (req.query.active === 'true') filter.isActive = true;
  if (req.query.active === 'false') filter.isActive = false;
  if (req.query.symbol) filter.symbol = String(req.query.symbol).toUpperCase();
  const alerts = await PriceAlert.find(filter).sort({ createdAt: -1 }).limit(300).lean();
  sendSuccess(res, alerts.map(present));
});

const create = asyncHandler(async (req, res) => {
  const now = Date.now();
  let normalized;
  try { normalized = spec.normalizeAlertInput(req.body, { now }); } catch (e) { throw toAppError(e); }
  const inst = await activeInstrument(req.body && req.body.symbol);
  await assertUnderCap(req.userId);
  const alert = await PriceAlert.create({ userId: req.userId, ...fieldsFrom(normalized, inst, now) });
  sendSuccess(res, present(alert), 201);
});

const update = asyncHandler(async (req, res) => {
  const alert = await PriceAlert.findOne({ _id: req.params.id, userId: req.userId });
  if (!alert) throw new AppError('Alert not found', 404);
  const now = Date.now();
  let normalized;
  try { normalized = spec.normalizeAlertInput(req.body, { now }); } catch (e) { throw toAppError(e); }
  const inst = await activeInstrument((req.body && req.body.symbol) || alert.symbol);
  if (!alert.isActive) await assertUnderCap(req.userId, alert._id);
  alert.set(fieldsFrom(normalized, inst, now));
  await alert.save();
  alertEngine.forget(alert._id);
  sendSuccess(res, present(alert));
});

const remove = asyncHandler(async (req, res) => {
  const alert = await PriceAlert.findOneAndDelete({ _id: req.params.id, userId: req.userId });
  if (!alert) throw new AppError('Alert not found', 404);
  alertEngine.forget(alert._id);
  sendSuccess(res, { ok: true });
});

/**
 * Pause / resume. The body says which: { active: true | false }. A client on
 * a stale screen must not flip an alert the wrong way — "Pause" pressed on a
 * one-shot that already fired would otherwise re-arm it and fire it again.
 * No body keeps the old flip, for older apps.
 *
 * Resuming re-arms it like a new alert; one that had expired gets a fresh
 * default expiry, since resuming is a request to watch again.
 */
const toggle = asyncHandler(async (req, res) => {
  const alert = await PriceAlert.findOne({ _id: req.params.id, userId: req.userId });
  if (!alert) throw new AppError('Alert not found', 404);
  const now = Date.now();
  const want = req.body && typeof req.body.active === 'boolean' ? req.body.active : !alert.isActive;
  if (want === alert.isActive) return sendSuccess(res, present(alert));
  if (want) {
    await assertUnderCap(req.userId, alert._id);
    alert.isActive = true;
    alert.triggeredAt = null;
    alert.triggeredPrice = null;
    alert.lastFiredBarTime = null;
    alert.armedAt = new Date(now);
    alert.expiredAt = null;
    if (alert.expiresAt && alert.expiresAt.getTime() <= now) {
      alert.expiresAt = new Date(now + spec.LIMITS.defaultExpiryDays * 86400000);
    }
  } else {
    alert.isActive = false;
  }
  await alert.save();
  alertEngine.forget(alert._id);
  sendSuccess(res, present(alert));
});

module.exports = { list, create, update, remove, toggle, _present: present };
