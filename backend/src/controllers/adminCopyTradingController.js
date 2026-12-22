/**
 * Admin → Master & Strategy Management.
 *
 * Two lists over the same data: masters (a TraderProfile + their strategies)
 * and strategies (a CopyBox). Both are built as aggregations rather than
 * find-then-decorate, because the sortable columns the screen offers — most
 * fee collected, most followers, ROI — live in three different collections,
 * and sorting a page in memory would sort only that page.
 *
 * Fee columns come from MasterFeePeriod (see copyFeePeriods.service): the
 * monthly buckets that decide what a master may actually withdraw.
 */
const mongoose = require('mongoose');
const CopyBox = require('../models/CopyBox');
const CopyRelation = require('../models/CopyRelation');
const TraderProfile = require('../models/TraderProfile');
const MasterFeePeriod = require('../models/MasterFeePeriod');
const { AuditLog } = require('../models/index');
const feePeriods = require('../services/copyFeePeriods.service');
const { sendSuccess, asyncHandler, AppError } = require('../utils/errors');
const { ROLES } = require('../config/constants');

const oid = (id) => mongoose.Types.ObjectId.createFromHexString(String(id));
const round2 = (x) => Math.round((Number(x) || 0) * 100) / 100;
const rx = (s) => new RegExp(String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');

// ADMIN sees only their own subtree; SUPER_ADMIN sees everything.
const scopeUserIds = async (req) => {
  if (req.user.role !== ROLES.ADMIN) return null;
  const User = require('../models/User');
  return User.find({ adminId: req.user._id }).distinct('_id');
};

/**
 * Tier badge. Derived rather than stored so it can never go stale, unless an
 * admin pinned one — `levelLocked` is what that pin looks like.
 */
function deriveLevel(followers = 0, collectedUsd = 0) {
  if (followers >= 500 || collectedUsd >= 50000) return 'DIAMOND';
  if (followers >= 100 || collectedUsd >= 10000) return 'GOLD';
  if (followers >= 20 || collectedUsd >= 1000) return 'SILVER';
  return 'BRONZE';
}

const SORTS = {
  'most-fee': { feeCollected: -1 },
  'most-followers': { followers: -1 },
  'most-strategies': { totalStrategies: -1 },
  'highest-roi': { roiPct: -1 },
  'highest-pnl': { pnlUsd: -1 },
  newest: { createdAt: -1 },
  oldest: { createdAt: 1 },
};

// ─── Stat cards ──────────────────────────────────────────────────────
/** GET /api/admin/copy-trading/stats?period=YYYY-MM */
const stats = asyncHandler(async (req, res) => {
  const scope = await scopeUserIds(req);
  const userMatch = scope ? { userId: { $in: scope } } : {};
  const period = req.query.period && /^\d{4}-\d{2}$/.test(req.query.period) ? req.query.period : null;

  const [masters, strategies, followers, fees, monthFees] = await Promise.all([
    TraderProfile.aggregate([
      { $match: userMatch },
      { $group: { _id: '$status', n: { $sum: 1 } } },
    ]),
    CopyBox.aggregate([
      { $match: userMatch },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          active: { $sum: { $cond: [{ $and: [{ $eq: ['$status', 'ACTIVE'] }, { $ne: ['$archived', true] }] }, 1, 0] } },
          suspended: { $sum: { $cond: [{ $eq: ['$status', 'SUSPENDED'] }, 1, 0] } },
          archived: { $sum: { $cond: [{ $eq: ['$archived', true] }, 1, 0] } },
          verified: { $sum: { $cond: [{ $eq: ['$verified', true] }, 1, 0] } },
        },
      },
    ]),
    CopyRelation.countDocuments({ status: 'ACTIVE', ...(scope ? { masterId: { $in: scope } } : {}) }),
    feePeriods.platformTotals(),
    feePeriods.platformTotals({ period: period || feePeriods.currentPeriod() }),
  ]);

  const byStatus = Object.fromEntries(masters.map((m) => [m._id || 'ACTIVE', m.n]));
  const s = strategies[0] || {};

  sendSuccess(res, {
    period: period || feePeriods.currentPeriod(),
    masters: {
      total: masters.reduce((n, m) => n + m.n, 0),
      active: byStatus.ACTIVE || 0,
      restricted: byStatus.RESTRICTED || 0,
      suspended: byStatus.SUSPENDED || 0,
      followers,
    },
    strategies: {
      total: s.total || 0, active: s.active || 0, suspended: s.suspended || 0,
      archived: s.archived || 0, verified: s.verified || 0,
    },
    fees: {
      monthlyCollected: monthFees.collected,
      withdrawable: fees.eligible,
      locked: fees.locked,
      lifetimeCollected: fees.collected,
      lifetimeWithdrawn: fees.withdrawn,
    },
    withdrawals: {
      eligible: fees.eligibleCount,
      pending: fees.pendingCount,
      rejected: fees.rejectedCount,
    },
  });
});

// ─── Master list ─────────────────────────────────────────────────────
/** GET /api/admin/copy-trading/masters?search=&status=&level=&sort=&page=&limit= */
const masters = asyncHandler(async (req, res) => {
  const { search, status, level } = req.query;
  const sort = SORTS[req.query.sort] || SORTS['most-fee'];
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 10));
  const scope = await scopeUserIds(req);

  const match = {};
  if (scope) match.userId = { $in: scope };
  if (status) match.status = String(status).toUpperCase();
  if (level) match.level = String(level).toUpperCase();

  const pipeline = [
    { $match: match },
    { $lookup: { from: 'users', localField: 'userId', foreignField: '_id', as: 'user' } },
    // Preserved: a profile whose User row is gone must still be listed, or this
    // list and the stat card (which counts profiles directly) would disagree.
    { $unwind: { path: '$user', preserveNullAndEmptyArrays: true } },
  ];

  if (search) {
    const r = rx(search);
    pipeline.push({
      $match: {
        $or: [
          { 'user.email': r }, { 'user.firstName': r }, { 'user.lastName': r },
          { 'user.userUid': r }, { displayName: r },
        ],
      },
    });
  }

  pipeline.push(
    // Strategy counts. `profitable` is by lifetime P&L, which is the number
    // the master is actually judged on, not by win count.
    {
      $lookup: {
        from: 'copyboxes', localField: 'userId', foreignField: 'userId', as: 'boxes',
        pipeline: [{ $project: { status: 1, archived: 1, cumulativePnl: 1, followers: 1 } }],
      },
    },
    {
      $lookup: {
        from: 'masterfeeperiods', localField: 'userId', foreignField: 'masterId', as: 'periods',
        pipeline: [{ $project: { collectedUsd: 1, withdrawnUsd: 1, status: 1, period: 1 } }],
      },
    },
    {
      $addFields: {
        pnlUsd: { $toDouble: { $ifNull: ['$cumulativePnl', '0'] } },
        totalStrategies: { $size: '$boxes' },
        activeStrategies: {
          $size: { $filter: { input: '$boxes', as: 'b', cond: { $and: [{ $eq: ['$$b.status', 'ACTIVE'] }, { $ne: ['$$b.archived', true] }] } } },
        },
        inactiveStrategies: {
          $size: { $filter: { input: '$boxes', as: 'b', cond: { $ne: ['$$b.status', 'ACTIVE'] } } },
        },
        profitableStrategies: {
          $size: { $filter: { input: '$boxes', as: 'b', cond: { $gt: [{ $toDouble: { $ifNull: ['$$b.cumulativePnl', '0'] } }, 0] } } },
        },
        lossMakingStrategies: {
          $size: { $filter: { input: '$boxes', as: 'b', cond: { $lt: [{ $toDouble: { $ifNull: ['$$b.cumulativePnl', '0'] } }, 0] } } },
        },
        feeCollected: { $sum: '$periods.collectedUsd' },
        feeWithdrawn: { $sum: '$periods.withdrawnUsd' },
        feePending: {
          $sum: { $map: {
            input: { $filter: { input: '$periods', as: 'p', cond: { $in: ['$$p.status', ['PENDING', 'REJECTED']] } } },
            as: 'p', in: '$$p.collectedUsd',
          } },
        },
        feeReady: {
          $sum: { $map: {
            input: { $filter: { input: '$periods', as: 'p', cond: { $eq: ['$$p.status', 'ELIGIBLE'] } } },
            as: 'p', in: '$$p.collectedUsd',
          } },
        },
      },
    },
    { $sort: { pinned: -1, ...sort, _id: 1 } },
    {
      $facet: {
        rows: [{ $skip: (page - 1) * limit }, { $limit: limit }],
        total: [{ $count: 'n' }],
      },
    },
  );

  const [out] = await TraderProfile.aggregate(pipeline);
  const nowPeriod = feePeriods.currentPeriod();

  const rows = (out.rows || []).map((m) => {
    const thisMonth = (m.periods || []).filter((p) => p.period === nowPeriod);
    const sumBy = (arr, f) => round2(arr.reduce((n, p) => n + (f(p) || 0), 0));
    return {
      id: String(m.userId),
      profileId: String(m._id),
      name: [m.user?.firstName, m.user?.lastName].filter(Boolean).join(' ') || m.displayName || '—',
      email: m.user?.email || '—',
      userUid: m.user?.userUid || null,
      avatarUrl: m.avatarUrl || '',
      verified: m.user?.kycStatus === 'APPROVED',
      status: m.status || 'ACTIVE',
      level: m.levelLocked ? m.level : deriveLevel(m.followers, m.feeCollected),
      levelLocked: !!m.levelLocked,
      pinned: !!m.pinned,
      revenueLocked: !!m.revenueLocked,
      strategies: {
        total: m.totalStrategies, active: m.activeStrategies, inactive: m.inactiveStrategies,
        profitable: m.profitableStrategies, lossMaking: m.lossMakingStrategies,
      },
      followers: m.followers || 0,
      fee: {
        collected: round2(m.feeCollected),
        withdrawn: round2(m.feeWithdrawn),
        withdrawnThisMonth: sumBy(thisMonth.filter((p) => p.status === 'RELEASED'), (p) => p.withdrawnUsd),
        pending: round2(m.feePending),
        pendingThisMonth: sumBy(thisMonth.filter((p) => ['PENDING', 'REJECTED'].includes(p.status)), (p) => p.collectedUsd),
        ready: round2(m.feeReady),
        readyThisMonth: sumBy(thisMonth.filter((p) => p.status === 'ELIGIBLE'), (p) => p.collectedUsd),
      },
      pnl: { lifetime: round2(m.pnlUsd), roiPct: m.roiPct || 0 },
      createdAt: m.createdAt,
    };
  });

  sendSuccess(res, { masters: rows, total: (out.total[0] || {}).n || 0, page, limit });
});

// ─── Strategy list ───────────────────────────────────────────────────
/** GET /api/admin/copy-trading/strategies?search=&status=&level=&masterId=&sort=&page=&limit= */
const strategies = asyncHandler(async (req, res) => {
  const { search, status, level, masterId } = req.query;
  const sort = SORTS[req.query.sort] || SORTS['most-fee'];
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 10));
  const scope = await scopeUserIds(req);

  const match = {};
  if (scope) match.userId = { $in: scope };
  if (masterId) match.userId = oid(masterId);
  if (level) match.level = String(level).toUpperCase();
  if (status === 'ARCHIVED') match.archived = true;
  else if (status) { match.status = String(status).toUpperCase(); match.archived = { $ne: true }; }

  const pipeline = [
    { $match: match },
    { $lookup: { from: 'users', localField: 'userId', foreignField: '_id', as: 'user' } },
    // Preserved: a profile whose User row is gone must still be listed, or this
    // list and the stat card (which counts profiles directly) would disagree.
    { $unwind: { path: '$user', preserveNullAndEmptyArrays: true } },
  ];

  if (search) {
    const r = rx(search);
    pipeline.push({
      $match: {
        $or: [
          { displayName: r }, { strategyCode: r }, { accountNumber: r },
          { 'user.email': r }, { 'user.firstName': r }, { 'user.lastName': r }, { 'user.userUid': r },
        ],
      },
    });
  }

  pipeline.push(
    {
      $lookup: {
        from: 'masterfeeperiods', localField: '_id', foreignField: 'boxId', as: 'periods',
        pipeline: [{ $project: { collectedUsd: 1, withdrawnUsd: 1, status: 1, period: 1 } }],
      },
    },
    {
      $addFields: {
        pnlUsd: { $toDouble: { $ifNull: ['$cumulativePnl', '0'] } },
        winRate: { $cond: [{ $gt: ['$totalTrades', 0] }, { $multiply: [{ $divide: ['$wins', '$totalTrades'] }, 100] }, 0] },
        feeCollected: { $sum: '$periods.collectedUsd' },
        feeWithdrawn: { $sum: '$periods.withdrawnUsd' },
        feePending: {
          $sum: { $map: {
            input: { $filter: { input: '$periods', as: 'p', cond: { $in: ['$$p.status', ['PENDING', 'REJECTED']] } } },
            as: 'p', in: '$$p.collectedUsd',
          } },
        },
        feeReady: {
          $sum: { $map: {
            input: { $filter: { input: '$periods', as: 'p', cond: { $eq: ['$$p.status', 'ELIGIBLE'] } } },
            as: 'p', in: '$$p.collectedUsd',
          } },
        },
      },
    },
    { $sort: { pinned: -1, ...sort, _id: 1 } },
    { $facet: { rows: [{ $skip: (page - 1) * limit }, { $limit: limit }], total: [{ $count: 'n' }] } },
  );

  const [out] = await CopyBox.aggregate(pipeline);
  const nowPeriod = feePeriods.currentPeriod();

  const rows = (out.rows || []).map((b) => {
    const thisMonth = (b.periods || []).filter((p) => p.period === nowPeriod);
    const sumBy = (arr, f) => round2(arr.reduce((n, p) => n + (f(p) || 0), 0));
    return {
      id: String(b._id),
      code: b.strategyCode || `STR-${String(b._id).slice(-6).toUpperCase()}`,
      name: b.displayName || b.accountNumber || 'Untitled strategy',
      accountNumber: b.accountNumber || '',
      master: {
        id: String(b.userId),
        name: [b.user?.firstName, b.user?.lastName].filter(Boolean).join(' ') || '—',
        userUid: b.user?.userUid || null,
        verified: b.user?.kycStatus === 'APPROVED',
      },
      status: b.archived ? 'ARCHIVED' : (b.status || 'ACTIVE'),
      archived: !!b.archived,
      verified: !!b.verified,
      pinned: !!b.pinned,
      revenueLocked: !!b.revenueLocked,
      level: b.levelLocked ? b.level : deriveLevel(b.followers, b.feeCollected),
      isPublic: !!b.isPublic,
      performanceFeePercent: b.performanceFeePercent,
      roiPct: round2(b.roiPct),
      winRate: round2(b.winRate),
      followers: b.followers || 0,
      totalTrades: b.totalTrades || 0,
      wins: b.wins || 0,
      fee: {
        collected: round2(b.feeCollected),
        withdrawn: round2(b.feeWithdrawn),
        pending: round2(b.feePending),
        ready: round2(b.feeReady),
        readyThisMonth: sumBy(thisMonth.filter((p) => p.status === 'ELIGIBLE'), (p) => p.collectedUsd),
        pendingThisMonth: sumBy(thisMonth.filter((p) => ['PENDING', 'REJECTED'].includes(p.status)), (p) => p.collectedUsd),
        withdrawnThisMonth: sumBy(thisMonth.filter((p) => p.status === 'RELEASED'), (p) => p.withdrawnUsd),
      },
      pnl: { lifetime: round2(b.pnlUsd) },
      createdAt: b.createdAt,
    };
  });

  sendSuccess(res, { strategies: rows, total: (out.total[0] || {}).n || 0, page, limit });
});

// ─── Strategy detail (the expanded Overview panel) ───────────────────
/** GET /api/admin/copy-trading/strategies/:id */
const strategyDetail = asyncHandler(async (req, res) => {
  const box = await CopyBox.findById(req.params.id).lean();
  if (!box) throw new AppError('Strategy not found.', 404, 'NOT_FOUND');

  const [rels, periods] = await Promise.all([
    CopyRelation.find({ masterBoxId: box._id })
      .select('status startedAt stoppedAt wins losses tradesCopied runningPnl performanceFeePaid').lean(),
    MasterFeePeriod.find({ boxId: box._id }).sort({ period: -1 }).limit(24).lean(),
  ]);

  const monthAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const active = rels.filter((r) => r.status === 'ACTIVE');
  const trades = box.totalTrades || 0;
  const wins = box.wins || 0;
  const losses = Math.max(0, trades - wins);
  const pnl = Number(box.cumulativePnl) || 0;

  const released = periods.filter((p) => p.status === 'RELEASED');
  const lastWithdrawal = released.length
    ? released.reduce((a, b) => (new Date(a.releasedAt) > new Date(b.releasedAt) ? a : b)).releasedAt
    : null;

  sendSuccess(res, {
    summary: {
      code: box.strategyCode || `STR-${String(box._id).slice(-6).toUpperCase()}`,
      name: box.displayName || box.accountNumber,
      accountType: box.accountType || '—',
      performanceFeePercent: box.performanceFeePercent,
      visibility: box.isPublic ? 'Public' : 'Private',
      copyStatus: box.status === 'ACTIVE' && !box.archived ? 'Enabled' : 'Disabled',
      copiedBy: active.length,
      currency: 'USD',
      createdAt: box.createdAt,
      riskBadge: box.riskBadge,
    },
    performance: {
      totalTrades: trades,
      winRate: trades ? round2((wins / trades) * 100) : 0,
      totalPnl: round2(pnl),
      profitTrades: wins,
      lossTrades: losses,
      // Average per WINNING and per LOSING trade is not stored per-trade on the
      // box, so these are the honest derivable version: average across all.
      averagePnl: trades ? round2(pnl / trades) : 0,
      roiPct: round2(box.roiPct),
      // Not derivable from what we store today — see the note in the response.
      maxDrawdownPct: null, sharpeRatio: null, profitFactor: null,
      bestTrade: null, worstTrade: null,
    },
    followers: {
      total: rels.length,
      activeCopying: active.length,
      stoppedCopying: rels.filter((r) => r.status !== 'ACTIVE').length,
      newThisMonth: rels.filter((r) => r.startedAt && new Date(r.startedAt) >= monthAgo).length,
      lostThisMonth: rels.filter((r) => r.stoppedAt && new Date(r.stoppedAt) >= monthAgo).length,
    },
    activity: {
      totalTradesCopied: rels.reduce((n, r) => n + (r.tradesCopied || 0), 0),
      followerWins: rels.reduce((n, r) => n + (r.wins || 0), 0),
      followerLosses: rels.reduce((n, r) => n + (r.losses || 0), 0),
      followerPnl: round2(rels.reduce((n, r) => n + (Number(r.runningPnl) || 0), 0)),
      feePaidByFollowers: round2(rels.reduce((n, r) => n + (Number(r.performanceFeePaid) || 0), 0)),
    },
    fee: {
      collected: round2(periods.reduce((n, p) => n + (p.collectedUsd || 0), 0)),
      withdrawn: round2(periods.reduce((n, p) => n + (p.withdrawnUsd || 0), 0)),
      ready: round2(periods.filter((p) => p.status === 'ELIGIBLE').reduce((n, p) => n + p.collectedUsd, 0)),
      pending: round2(periods.filter((p) => ['PENDING', 'REJECTED'].includes(p.status)).reduce((n, p) => n + p.collectedUsd, 0)),
      lastWithdrawal,
    },
    periods: periods.map((p) => ({
      period: p.period, collected: round2(p.collectedUsd), withdrawn: round2(p.withdrawnUsd),
      status: p.status, reason: p.reason, evaluatedPnlUsd: p.evaluatedPnlUsd, evaluatedAt: p.evaluatedAt,
    })),
    // Named explicitly so the UI can dim exactly these and nothing else.
    unavailableMetrics: ['maxDrawdownPct', 'sharpeRatio', 'profitFactor', 'bestTrade', 'worstTrade', 'averageHoldingTime', 'totalVolume', 'buySellSplit'],
  });
});

// ─── Bulk actions ────────────────────────────────────────────────────
const MASTER_ACTIONS = ['suspend', 'restrict', 'activate', 'lock-revenue', 'unlock-revenue', 'pin', 'unpin', 'set-level'];
const STRATEGY_ACTIONS = ['suspend', 'activate', 'deactivate', 'archive', 'unarchive', 'verify', 'unverify', 'pin', 'unpin', 'lock-revenue', 'unlock-revenue', 'change-fee', 'reset-statistics', 'force-close-followers'];

/** POST /api/admin/copy-trading/bulk  { scope, ids, action, value? } */
const bulkAction = asyncHandler(async (req, res) => {
  const { scope, ids, action, value } = req.body || {};
  if (!['master', 'strategy'].includes(scope)) throw new AppError('`scope` must be "master" or "strategy".', 400, 'VALIDATION_ERROR');
  if (!Array.isArray(ids) || !ids.length) throw new AppError('`ids` must be a non-empty array.', 400, 'VALIDATION_ERROR');
  const allowed = scope === 'master' ? MASTER_ACTIONS : STRATEGY_ACTIONS;
  if (!allowed.includes(action)) throw new AppError(`Unsupported action "${action}" for ${scope}.`, 400, 'VALIDATION_ERROR');

  const objIds = ids.map(oid);
  let affected = 0;
  let extra = {};

  if (scope === 'master') {
    const set = {
      suspend: { status: 'SUSPENDED' }, restrict: { status: 'RESTRICTED' }, activate: { status: 'ACTIVE' },
      'lock-revenue': { revenueLocked: true }, 'unlock-revenue': { revenueLocked: false },
      pin: { pinned: true }, unpin: { pinned: false },
      'set-level': { level: String(value || 'BRONZE').toUpperCase(), levelLocked: true },
    }[action];
    const r = await TraderProfile.updateMany({ userId: { $in: objIds } }, { $set: set });
    affected = r.modifiedCount;

    // Suspending a master must actually stop the copying, not just hide them —
    // otherwise followers keep mirroring a master the platform has cut off.
    if (action === 'suspend') {
      const stopped = await CopyRelation.updateMany(
        { masterId: { $in: objIds }, status: 'ACTIVE' },
        { $set: { status: 'STOPPED', stoppedAt: new Date() } }
      );
      await CopyBox.updateMany({ userId: { $in: objIds } }, { $set: { status: 'SUSPENDED' } });
      extra.followersStopped = stopped.modifiedCount;
    }
  } else {
    if (action === 'change-fee') {
      const pct = Number(value);
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) throw new AppError('`value` must be a percentage between 0 and 100.', 400, 'VALIDATION_ERROR');
      const r = await CopyBox.updateMany({ _id: { $in: objIds } }, { $set: { performanceFeePercent: pct } });
      affected = r.modifiedCount;
    } else if (action === 'reset-statistics') {
      const r = await CopyBox.updateMany({ _id: { $in: objIds } }, {
        $set: { totalTrades: 0, wins: 0, cumulativePnl: '0', roiPct: 0 },
      });
      affected = r.modifiedCount;
    } else if (action === 'force-close-followers') {
      const r = await CopyRelation.updateMany(
        { masterBoxId: { $in: objIds }, status: 'ACTIVE' },
        { $set: { status: 'STOPPED', stoppedAt: new Date() } }
      );
      affected = r.modifiedCount;
      await CopyBox.updateMany({ _id: { $in: objIds } }, { $set: { followers: 0 } });
    } else {
      const set = {
        suspend: { status: 'SUSPENDED' }, activate: { status: 'ACTIVE' }, deactivate: { status: 'INACTIVE' },
        archive: { archived: true, archivedAt: new Date() }, unarchive: { archived: false, archivedAt: null },
        verify: { verified: true }, unverify: { verified: false },
        pin: { pinned: true }, unpin: { pinned: false },
        'lock-revenue': { revenueLocked: true }, 'unlock-revenue': { revenueLocked: false },
      }[action];
      const r = await CopyBox.updateMany({ _id: { $in: objIds } }, { $set: set });
      affected = r.modifiedCount;
    }
  }

  await AuditLog.create({
    actorId: req.userId, actorRole: req.user.role,
    action: `COPY_${scope.toUpperCase()}_${action.toUpperCase().replace(/-/g, '_')}`,
    targetType: scope === 'master' ? 'USER' : 'COPY_BOX',
    targetId: ids.join(','),
    metadata: { action, value: value ?? null, count: ids.length, affected, ...extra },
    ip: req.ip, userAgent: req.headers['user-agent'],
  });

  sendSuccess(res, { scope, action, requested: ids.length, affected, ...extra });
});

// ─── Fee period maintenance ──────────────────────────────────────────
/** POST /api/admin/copy-trading/fee-periods/rebuild */
const rebuildFeePeriods = asyncHandler(async (req, res) => {
  const built = await feePeriods.rebuild({ masterId: req.body?.masterId });
  const evaluated = await feePeriods.evaluateClosedPeriods({ masterId: req.body?.masterId });
  await AuditLog.create({
    actorId: req.userId, actorRole: req.user.role, action: 'COPY_FEE_PERIODS_REBUILD',
    targetType: 'SYSTEM', targetId: 'copy-fee-periods',
    metadata: { ...built, ...evaluated }, ip: req.ip, userAgent: req.headers['user-agent'],
  });
  sendSuccess(res, { ...built, ...evaluated });
});

/** POST /api/admin/copy-trading/fee-periods/:id/release */
const releaseFeePeriod = asyncHandler(async (req, res) => {
  const { doc, released } = await feePeriods.release(req.params.id, { reason: `Released by ${req.user.role}` });
  if (!doc) throw new AppError('Fee period not found.', 404, 'NOT_FOUND');
  // `released` — not the resulting status — is what says this call did it. An
  // already-RELEASED period must not answer "paid" a second time.
  if (!released) throw new AppError(`Only an ELIGIBLE period can be released (this one is ${doc.status}).`, 409, 'CONFLICT');
  await AuditLog.create({
    actorId: req.userId, actorRole: req.user.role, action: 'COPY_FEE_PERIOD_RELEASE',
    targetType: 'COPY_FEE_PERIOD', targetId: String(doc._id),
    metadata: { period: doc.period, amountUsd: doc.collectedUsd },
    ip: req.ip, userAgent: req.headers['user-agent'],
  });
  sendSuccess(res, { id: String(doc._id), period: doc.period, status: doc.status, amountUsd: doc.collectedUsd });
});

module.exports = {
  stats, masters, strategies, strategyDetail,
  bulkAction, rebuildFeePeriods, releaseFeePeriod,
};
