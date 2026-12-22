/**
 * signalController — Signals & Research (Technical Analysis).
 *
 * Client (any signed-in user, their broker's signals only):
 *   GET  /api/signals                       ?status=active|closed|all&symbol=
 *   GET  /api/signals/stats                 active count, hit rate
 *   GET  /api/signals/technicals/:symbol    ?timeframe=5m…1w — the live reading
 *
 * Desk (SUPER_ADMIN / BROKER_ADMIN / ADMIN with the SIGNALS module):
 *   GET    /api/admin/signals
 *   POST   /api/admin/signals
 *   PUT    /api/admin/signals/:id
 *   POST   /api/admin/signals/:id/close     { status: CLOSED | CANCELLED, note }
 *   DELETE /api/admin/signals/:id
 *   GET    /api/admin/signals/technicals/:symbol
 */
const Signal = require('../models/Signal');
const { AuditLog } = require('../models');
const signals = require('../services/signal.service');
const technicals = require('../services/technicals.service');
const { sendSuccess, asyncHandler, AppError } = require('../utils/errors');

const actorOf = (req) => ({
  id: req.userId,
  name: [req.user?.firstName, req.user?.lastName].filter(Boolean).join(' ') || req.user?.email || 'Desk',
});

async function audit(req, action, targetId, metadata = {}) {
  try {
    await AuditLog.create({
      actorId: req.userId, actorRole: req.user?.role, action,
      targetType: 'SIGNAL', targetId: targetId != null ? String(targetId) : undefined,
      metadata, ip: req.ip, userAgent: req.headers['user-agent'],
    });
  } catch (_) { /* non-fatal */ }
}

// ── client ──
const clientList = asyncHandler(async (req, res) => {
  const status = ['active', 'closed', 'all'].includes(req.query.status) ? req.query.status : 'active';
  sendSuccess(res, await signals.list({ status, symbol: req.query.symbol, limit: req.query.limit, page: req.query.page }));
});

const clientStats = asyncHandler(async (req, res) => {
  sendSuccess(res, await signals.stats());
});

const technicalsFor = asyncHandler(async (req, res) => {
  sendSuccess(res, await technicals.technicalsFor(req.params.symbol, String(req.query.timeframe || '1h')));
});

// ── desk ──
const adminList = asyncHandler(async (req, res) => {
  const status = ['active', 'closed', 'all'].includes(req.query.status) ? req.query.status : 'all';
  const [data, stats] = await Promise.all([
    signals.list({ status, symbol: req.query.symbol, limit: req.query.limit, page: req.query.page }),
    signals.stats(),
  ]);
  sendSuccess(res, { ...data, stats });
});

const create = asyncHandler(async (req, res) => {
  const sig = await signals.createSignal(req.body, actorOf(req));
  await audit(req, 'SIGNAL_CREATE', sig._id, {
    symbol: sig.symbol, side: sig.side, entry: sig.entry, stopLoss: sig.stopLoss, targets: sig.targets, source: sig.source,
  });
  sendSuccess(res, sig, 201);
});

const update = asyncHandler(async (req, res) => {
  const sig = await signals.updateSignal(req.params.id, req.body);
  await audit(req, 'SIGNAL_UPDATE', sig._id, { entry: sig.entry, stopLoss: sig.stopLoss, targets: sig.targets });
  sendSuccess(res, sig);
});

const close = asyncHandler(async (req, res) => {
  const sig = await signals.closeSignal(req.params.id, { status: req.body?.status || 'CLOSED', note: req.body?.note });
  await audit(req, 'SIGNAL_CLOSE', sig._id, { status: sig.status, closePrice: sig.closePrice, note: sig.closeNote });
  sendSuccess(res, sig);
});

const remove = asyncHandler(async (req, res) => {
  const sig = await Signal.findById(req.params.id);
  if (!sig) throw new AppError('Signal not found', 404, 'SIGNAL_NOT_FOUND');
  await sig.deleteOne();
  await audit(req, 'SIGNAL_DELETE', sig._id, { symbol: sig.symbol, side: sig.side, status: sig.status });
  sendSuccess(res, { _id: sig._id });
});

module.exports = { clientList, clientStats, technicalsFor, adminList, create, update, close, remove };
