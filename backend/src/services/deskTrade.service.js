/**
 * deskTrade.service — what the dealing desk does on a client's behalf.
 *
 *   searchClients     find a client by name, email, phone, user id or uid
 *   clientAccounts    the client's live trading accounts
 *   placeForClient    place an order AS the client (phone orders):
 *                     the client's own order handler runs, inside the
 *                     client's broker (tenant), so every check a client order
 *                     gets — market hours, lot size, margin, leverage caps,
 *                     blocks, volume limits, routing — applies unchanged.
 *                     The order is stamped source DESK with who placed it and
 *                     the desk's note.
 *   deleteTrade       hide a CLOSED trade and its orders from the client
 *                     (history, Orders tab, reports, CSV). The wallet does
 *                     not move. The hidden orders are remembered on the
 *                     position so restoreTrade brings back exactly those.
 *   restoreTrade
 *
 * The HTTP layer (adminOrdersController) does the role and scope checks and
 * the audit log; this module does the work.
 */
const mongoose = require('mongoose');
const Order = require('../models/Order');
const Position = require('../models/Position');
const TradingAccount = require('../models/TradingAccount');
const User = require('../models/User');
const tenantService = require('./tenantService');
const { runWithTenant } = require('../context/tenantContext');
const { AppError } = require('../utils/errors');
const { ORDER_STATUS, POSITION_STATUS, ROLES } = require('../config/constants');

const NOTE_MIN = 3;
const NOTE_MAX = 500;
const REASON_MAX = 500;
/** Slack around a position's open/close time when matching its orders. */
const MATCH_SLACK_MS = 5000;

const isId = (v) => mongoose.isValidObjectId(String(v || ''));
const escapeRx = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const nameOf = (u) => (u ? ([u.firstName, u.lastName].filter(Boolean).join(' ').trim() || u.email || '') : '');

/**
 * Clients matching `q` (name, email, phone, userUid, or a 24-hex id), USER
 * role only, limited to `scopeIds` when the caller is scoped (null = all).
 */
async function searchClients({ q, scopeIds = null, limit = 20 }) {
  const text = String(q || '').trim();
  if (text.length < 2) return [];
  const rx = new RegExp(escapeRx(text), 'i');
  const or = [{ email: rx }, { firstName: rx }, { lastName: rx }, { userUid: rx }, { phone: rx }];
  if (isId(text)) or.push({ _id: text });
  // "Ravi Kumar" → first AND last name.
  const parts = text.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    or.push({ firstName: new RegExp(escapeRx(parts[0]), 'i'), lastName: new RegExp(escapeRx(parts.slice(1).join(' ')), 'i') });
  }
  const filter = { role: ROLES.USER, $or: or };
  if (scopeIds) filter._id = { $in: scopeIds };
  const rows = await User.find(filter)
    .select('firstName lastName email phone userUid isActive')
    .limit(Math.min(Number(limit) || 20, 50))
    .lean();
  return rows.map((u) => ({
    _id: String(u._id),
    name: nameOf(u),
    email: u.email || '',
    phone: u.phone || '',
    userUid: u.userUid || '',
    isActive: u.isActive !== false,
  }));
}

/** The client's live trading accounts, for the desk's account picker. */
async function clientAccounts(userId) {
  if (!isId(userId)) throw new AppError('Client not found', 404, 'CLIENT_NOT_FOUND');
  const rows = await TradingAccount.find({ userId, isActive: true })
    .select('accountNumber accountType customTypeName baseCurrency nickname status isTradingEnabled balance')
    .sort({ createdAt: 1 })
    .lean();
  return rows.map((a) => ({
    _id: String(a._id),
    accountNumber: a.accountNumber,
    accountType: a.accountType === 'CUSTOM' ? (a.customTypeName || 'CUSTOM') : a.accountType,
    baseCurrency: a.baseCurrency || 'USD',
    nickname: a.nickname || null,
    status: a.status || 'ACTIVE',
    isTradingEnabled: a.isTradingEnabled !== false,
  }));
}

/** Runs an asyncHandler-style handler and resolves with what it sends. */
function invoke(handler, req) {
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(payload) { resolve({ status: this.statusCode, body: payload }); return this; },
    };
    handler(req, res, (err) => reject(err || new AppError('The order was not placed.', 500, 'DESK_ORDER_NOT_PLACED')));
  });
}

/**
 * Places an order for the client, as the client.
 *
 * @param admin   the desk user (req.user)
 * @param body    { userId, accountId, symbol, side, quantity, orderMode, price,
 *                  stopLoss, takeProfit, leverage, productType, deskNote,
 *                  idempotencyKey }
 * @param meta    { requestId, ip }
 * @param placeOrder  the client order handler (injected so tests can fake it)
 */
async function placeForClient({ admin, body, meta = {}, placeOrder }) {
  const b = body || {};
  const note = String(b.deskNote || '').trim();
  if (note.length < NOTE_MIN) {
    throw new AppError('Write a desk note — who asked for this trade and when (e.g. "Phone call 10:30, 1 lot buy").', 400, 'DESK_NOTE_REQUIRED');
  }
  if (note.length > NOTE_MAX) throw new AppError(`The desk note can be at most ${NOTE_MAX} characters.`, 400, 'DESK_NOTE_TOO_LONG');
  if (!isId(b.userId)) throw new AppError('Choose the client.', 400, 'CLIENT_REQUIRED');
  if (!isId(b.accountId)) throw new AppError('Choose the trading account.', 400, 'ACCOUNT_REQUIRED');
  const side = String(b.side || '').toUpperCase();
  if (side !== 'BUY' && side !== 'SELL') throw new AppError('Choose Buy or Sell.', 400, 'SIDE_REQUIRED');
  const orderMode = String(b.orderMode || 'MARKET').toUpperCase();
  if (orderMode !== 'MARKET' && orderMode !== 'LIMIT') throw new AppError('Order type must be Market or Limit.', 400, 'ORDER_MODE_INVALID');
  if (orderMode === 'LIMIT' && !(Number(b.price) > 0)) throw new AppError('Enter the limit price.', 400, 'PRICE_REQUIRED');

  const client = await User.findById(b.userId).lean();
  if (!client || client.role !== ROLES.USER) throw new AppError('Client not found', 404, 'CLIENT_NOT_FOUND');
  if (client.isActive === false) throw new AppError('This client account is inactive.', 400, 'CLIENT_INACTIVE');
  const account = await TradingAccount.findOne({ _id: b.accountId, userId: client._id, isActive: true }).lean();
  if (!account) throw new AppError('That trading account does not belong to this client.', 404, 'ACCOUNT_NOT_FOUND');

  const orderBody = {
    accountId: String(account._id),
    symbol: String(b.symbol || '').toUpperCase(),
    side,
    orderMode,
    quantity: b.quantity,
    // The platform book only — a desk order never goes to the client's own
    // external broker account.
    destination: 'PLATFORM',
  };
  if (orderMode === 'LIMIT') orderBody.price = String(b.price);
  if (Number(b.stopLoss) > 0) orderBody.stopLoss = String(b.stopLoss);
  if (Number(b.takeProfit) > 0) orderBody.takeProfit = String(b.takeProfit);
  if (b.leverage !== undefined && b.leverage !== null && b.leverage !== '') orderBody.leverage = b.leverage;
  if (b.productType) orderBody.productType = String(b.productType).toUpperCase();
  if (b.idempotencyKey) orderBody.idempotencyKey = `desk:${String(b.idempotencyKey).slice(0, 80)}`;

  const req = {
    userId: client._id,
    user: client,
    body: orderBody,
    query: {},
    params: {},
    headers: {},
    ip: meta.ip || null,
    id: meta.requestId || null,
    desk: {
      placedBy: { userId: admin._id, name: nameOf(admin) || admin.email || 'Desk', role: admin.role },
      note,
    },
  };

  // Inside the client's broker, exactly as if the client had sent it.
  const tenant = client.tenantId
    ? (await tenantService.byIdAnyStatus(client.tenantId)) || (await tenantService.defaultTenant())
    : await tenantService.defaultTenant();
  const out = await runWithTenant(tenant, () => invoke(placeOrder, req));
  const order = out.body && out.body.data ? out.body.data : null;
  if (!order) throw new AppError('The order was not placed.', 500, 'DESK_ORDER_NOT_PLACED');
  return { order, client, account };
}

/**
 * The FILLED orders that made up a closed position: its opening fills (same
 * side) and its closing fills (opposite side, close-only), on the same
 * account, symbol and hedge side, between its open and close.
 */
async function ordersOfPosition(pos) {
  const opened = new Date(pos.openedAt || pos.createdAt).getTime();
  const closed = new Date(pos.closedAt || pos.updatedAt || Date.now()).getTime();
  const from = new Date(opened - MATCH_SLACK_MS);
  const to = new Date(closed + MATCH_SLACK_MS);
  const hedgeSide = pos.positionSide || (pos.side === 'BUY' ? 'LONG' : 'SHORT');
  const rows = await Order.find({
    accountId: pos.accountId,
    symbol: pos.symbol,
    status: ORDER_STATUS.FILLED,
    deletedAt: null,
    $and: [
      { $or: [{ positionSide: hedgeSide }, { positionSide: null }] },
      // A resting LIMIT was created before the position existed; it filled
      // (was last updated) inside the window.
      { $or: [{ createdAt: { $gte: from, $lte: to } }, { updatedAt: { $gte: from, $lte: to } }] },
    ],
  }).select('_id side closeOnly reduceOnly').lean();
  return rows
    .filter((o) => ((o.closeOnly || o.reduceOnly) ? o.side !== pos.side : o.side === pos.side))
    .map((o) => o._id);
}

async function deleteTrade({ positionId, actorId, reason, now = new Date() }) {
  const why = String(reason || '').trim();
  if (why.length < NOTE_MIN) throw new AppError('Write why this trade is being deleted.', 400, 'DELETE_REASON_REQUIRED');
  if (why.length > REASON_MAX) throw new AppError(`The reason can be at most ${REASON_MAX} characters.`, 400, 'DELETE_REASON_TOO_LONG');
  const pos = await Position.findById(positionId);
  if (!pos) throw new AppError('Trade not found', 404, 'TRADE_NOT_FOUND');
  if (pos.status !== POSITION_STATUS.CLOSED) {
    throw new AppError('Only a closed trade can be deleted. Close the position first.', 409, 'TRADE_NOT_CLOSED');
  }
  if (pos.deletedAt) throw new AppError('This trade is already deleted.', 409, 'TRADE_ALREADY_DELETED');

  const orderIds = await ordersOfPosition(pos);
  pos.deletedAt = now;
  pos.deletedBy = actorId;
  pos.deleteReason = why;
  pos.deletedOrderIds = orderIds;
  await pos.save();
  if (orderIds.length) {
    await Order.updateMany({ _id: { $in: orderIds } }, { $set: { deletedAt: now, deletedBy: actorId } });
  }
  return { position: pos, orderIds };
}

async function restoreTrade({ positionId }) {
  const pos = await Position.findById(positionId);
  if (!pos) throw new AppError('Trade not found', 404, 'TRADE_NOT_FOUND');
  if (!pos.deletedAt) throw new AppError('This trade is not deleted.', 409, 'TRADE_NOT_DELETED');
  const orderIds = pos.deletedOrderIds || [];
  const reason = pos.deleteReason;
  pos.deletedAt = null;
  pos.deletedBy = null;
  pos.deleteReason = null;
  pos.deletedOrderIds = undefined;
  await pos.save();
  if (orderIds.length) {
    await Order.updateMany({ _id: { $in: orderIds } }, { $set: { deletedAt: null, deletedBy: null } });
  }
  return { position: pos, orderIds, reason };
}

module.exports = {
  searchClients,
  clientAccounts,
  placeForClient,
  ordersOfPosition,
  deleteTrade,
  restoreTrade,
  _invoke: invoke,
};
