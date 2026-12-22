/**
 * tradingRulesController — Admin → Trading Rules.
 *
 *   GET  /api/admin/trading-rules                 the broker's rules + server defaults
 *   PUT  /api/admin/trading-rules                 save them
 *   GET  /api/admin/trading-rules/activity        accounts below the weekly minimum
 *   GET  /api/admin/trading-rules/shared-access   clients trading from one IP / device
 *
 * The rules are the broker's own (tradingRules.config is a per-broker key);
 * the two reports read the caller's broker only (tenant context) and an ADMIN
 * sees only the clients in their hierarchy.
 */
const mongoose = require('mongoose');
const Order = require('../models/Order');
const TradingAccount = require('../models/TradingAccount');
const User = require('../models/User');
const { AuditLog } = require('../models');
const tradingRules = require('../services/tradingRules.service');
const { sendSuccess, asyncHandler } = require('../utils/errors');
const { ROLES } = require('../config/constants');

const DAY = 24 * 60 * 60 * 1000;
const userName = (u) => (u ? ([u.firstName, u.lastName].filter(Boolean).join(' ') || u.email) : '—');

// SUPER_ADMIN / BROKER_ADMIN → null (everyone in the broker); ADMIN → their subtree.
async function scopeUserIds(req) {
  if (req.user.role === ROLES.ADMIN) {
    const users = await User.find({ adminId: req.user._id }).select('_id').lean();
    return users.map((u) => u._id);
  }
  return null;
}

// rules     the values in force (the broker's saved ones, else the defaults)
// defaults  the client spec's values every unsaved field falls back to
// saved     false while the broker runs on the defaults alone
// levels    the stop-out / margin-call levels the worker actually applies
const rulesPayload = async (rules) => ({
  rules,
  defaults: tradingRules.DEFAULTS,
  saved: await tradingRules.hasSavedRules(),
  levels: tradingRules.effectiveLevels(rules),
  server: tradingRules.serverLevels(),
});

const getRules = asyncHandler(async (req, res) => {
  sendSuccess(res, await rulesPayload(await tradingRules.getRules()));
});

const setRules = asyncHandler(async (req, res) => {
  const before = await tradingRules.getRules();
  const rules = await tradingRules.setRules(req.body, req.userId);
  try {
    await AuditLog.create({
      actorId: req.userId, actorRole: req.user?.role, action: 'TRADING_RULES_UPDATE',
      targetType: 'SETTING', targetId: tradingRules.KEY, metadata: { before, after: rules },
      ip: req.ip, userAgent: req.headers['user-agent'],
    });
  } catch (_) { /* non-fatal */ }
  sendSuccess(res, await rulesPayload(rules));
});

/**
 * Live accounts and their filled trades over the last `days` (default 7),
 * those under `min` (default: the broker's minWeeklyTrades) first. Demo and
 * practice accounts are left out — the rule is about live trading.
 */
const activity = asyncHandler(async (req, res) => {
  const rules = await tradingRules.getRules();
  const days = Math.min(Math.max(Number(req.query.days) || 7, 1), 90);
  const min = req.query.min !== undefined ? Math.max(Number(req.query.min) || 0, 0) : rules.minWeeklyTrades;
  const onlyBelow = String(req.query.onlyBelow || 'true') !== 'false';
  const since = new Date(Date.now() - days * DAY);

  const scope = await scopeUserIds(req);
  const accFilter = { isActive: true, accountType: { $nin: ['DEMO', 'VIRTUAL'] } };
  if (scope) accFilter.userId = { $in: scope };
  const accounts = await TradingAccount.find(accFilter)
    .select('userId accountNumber accountType status createdAt').lean();
  if (!accounts.length) return sendSuccess(res, { days, min, items: [] });

  const accIds = accounts.map((a) => a._id);
  // Filled orders are the trades a client "placed": both legs of a round trip
  // count, which is how the terms read ("10 trades per week").
  const counts = await Order.aggregate([
    { $match: { accountId: { $in: accIds }, status: { $in: ['FILLED', 'PARTIALLY_FILLED'] }, updatedAt: { $gte: since }, deletedAt: null } },
    { $group: { _id: '$accountId', trades: { $sum: 1 }, last: { $max: '$updatedAt' } } },
  ]);
  const byAcc = new Map(counts.map((c) => [String(c._id), c]));

  const users = await User.find({ _id: { $in: [...new Set(accounts.map((a) => String(a.userId)))] } })
    .select('firstName lastName email userUid managerId').lean();
  const uMap = new Map(users.map((u) => [String(u._id), u]));

  let items = accounts.map((a) => {
    const c = byAcc.get(String(a._id));
    const u = uMap.get(String(a.userId));
    return {
      accountId: a._id,
      accountNumber: a.accountNumber,
      accountType: a.accountType,
      status: a.status,
      userId: a.userId,
      userName: userName(u),
      userUid: u?.userUid || null,
      email: u?.email || null,
      trades: c ? c.trades : 0,
      lastTradeAt: c ? c.last : null,
      below: min > 0 ? (c ? c.trades : 0) < min : false,
    };
  });
  if (onlyBelow && min > 0) items = items.filter((i) => i.below);
  items.sort((x, y) => x.trades - y.trades || String(x.accountNumber).localeCompare(String(y.accountNumber)));
  sendSuccess(res, { days, min, total: items.length, items: items.slice(0, 1000) });
});

/**
 * Groups of two or more clients whose orders came from the same IP address
 * (by=ip) or the same device id (by=device) in the last `days` (default 30).
 * Each group lists the clients, their accounts and how many orders each placed
 * from there — the desk then decides (Orders → delete / reverse profit).
 */
const sharedAccess = asyncHandler(async (req, res) => {
  const by = String(req.query.by || 'ip').toLowerCase() === 'device' ? 'deviceId' : 'clientIp';
  const days = Math.min(Math.max(Number(req.query.days) || 30, 1), 180);
  const since = new Date(Date.now() - days * DAY);
  const scope = await scopeUserIds(req);

  const match = { createdAt: { $gte: since }, [by]: { $nin: [null, ''] }, source: { $ne: 'DESK' } };
  if (scope) match.userId = { $in: scope.map((id) => new mongoose.Types.ObjectId(String(id))) };

  const groups = await Order.aggregate([
    { $match: match },
    { $group: { _id: { key: `$${by}`, userId: '$userId' }, orders: { $sum: 1 }, accounts: { $addToSet: '$accountId' }, last: { $max: '$createdAt' } } },
    { $group: { _id: '$_id.key', users: { $push: { userId: '$_id.userId', orders: '$orders', accounts: '$accounts', last: '$last' } }, n: { $sum: 1 } } },
    { $match: { n: { $gt: 1 } } },
    { $sort: { n: -1 } },
    { $limit: 200 },
  ]);

  const userIds = [...new Set(groups.flatMap((g) => g.users.map((u) => String(u.userId))))];
  const accIds = [...new Set(groups.flatMap((g) => g.users.flatMap((u) => u.accounts.map(String))))];
  const [users, accs] = await Promise.all([
    User.find({ _id: { $in: userIds } }).select('firstName lastName email userUid').lean(),
    TradingAccount.find({ _id: { $in: accIds } }).select('accountNumber').lean(),
  ]);
  const uMap = new Map(users.map((u) => [String(u._id), u]));
  const aMap = new Map(accs.map((a) => [String(a._id), a.accountNumber]));

  const items = groups.map((g) => ({
    key: g._id,
    clients: g.users.length,
    users: g.users
      .map((u) => ({
        userId: u.userId,
        userName: userName(uMap.get(String(u.userId))),
        userUid: uMap.get(String(u.userId))?.userUid || null,
        email: uMap.get(String(u.userId))?.email || null,
        orders: u.orders,
        accounts: u.accounts.map((a) => aMap.get(String(a)) || String(a)),
        lastOrderAt: u.last,
      }))
      .sort((a, b) => b.orders - a.orders),
  }));
  sendSuccess(res, { by: by === 'deviceId' ? 'device' : 'ip', days, items });
});

module.exports = { getRules, setRules, activity, sharedAccess };
