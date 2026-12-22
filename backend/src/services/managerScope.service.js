/**
 * managerScope.service — the read-only modules a MANAGER may be granted
 * (Manager Access Control → REPORTS / AUDIT_LOGS), each held strictly to that
 * manager's own book. The admin console's versions (/api/admin/reports/trades,
 * /api/admin/audit-log) sit behind requireAdmin and read the whole platform
 * (or an ADMIN's tree); these never do:
 *
 *   tradesReport   trades where one leg is one of the manager's own clients
 *                  (user.managerId). The OTHER leg's user and account ids are
 *                  blanked — a counterparty belongs to someone else's book.
 *   auditLog       the manager's OWN actions only (actorId = the manager):
 *                  clients opened, passwords reset, funds added… Entries about
 *                  their clients written by admins are not theirs to read
 *                  (they carry the admin's identity and IP).
 *
 * The routes (routes/hierarchy.js) gate each by its manager permission; the
 * scope is applied here, from the caller's id, never from the query.
 */
const mongoose = require('mongoose');
const User = require('../models/User');
const Trade = require('../models/Trade');
const { AuditLog } = require('../models');
const { ROLES } = require('../config/constants');
const { applyDateRange, applyDateTimeRange } = require('../utils/dateRange');

/** The manager's own clients' ids. */
async function ownUserIds(managerId) {
  const rows = await User.find({ role: ROLES.USER, managerId }).select('_id').lean();
  return rows.map((u) => u._id);
}

const _escape = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function tradesReport(manager, query = {}) {
  const own = await ownUserIds(manager._id);
  if (!own.length) return [];
  const ownSet = new Set(own.map(String));
  const filter = { $or: [{ buyUserId: { $in: own } }, { sellUserId: { $in: own } }] };
  if (query.symbol) filter.symbol = String(query.symbol).toUpperCase();
  applyDateRange(filter, 'executedAt', query.from, query.to);
  const limit = Math.min(1000, Math.max(1, Number(query.limit) || 500));
  const trades = await Trade.find(filter).sort({ executedAt: -1 }).limit(limit).lean();
  return trades.map((t) => {
    const out = { ...t };
    if (!ownSet.has(String(t.buyUserId))) { out.buyUserId = null; out.buyAccountId = null; out.buyOrderId = null; }
    if (!ownSet.has(String(t.sellUserId))) { out.sellUserId = null; out.sellAccountId = null; out.sellOrderId = null; }
    return out;
  });
}

async function auditLog(manager, query = {}) {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(200, Math.max(1, Number(query.limit) || 50));
  const filter = { actorId: new mongoose.Types.ObjectId(String(manager._id)) };
  applyDateTimeRange(filter, 'createdAt', query.from, query.to);
  if (query.q && String(query.q).trim()) {
    const esc = _escape(String(query.q).trim());
    const rx = new RegExp(esc, 'i');
    filter.$or = [
      { action: rx }, { targetType: rx }, { ip: rx },
      { $expr: { $regexMatch: { input: { $toString: { $ifNull: ['$targetId', ''] } }, regex: esc, options: 'i' } } },
    ];
  }
  const [items, total] = await Promise.all([
    AuditLog.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    AuditLog.countDocuments(filter),
  ]);
  return { items, total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) };
}

module.exports = { ownUserIds, tradesReport, auditLog };
