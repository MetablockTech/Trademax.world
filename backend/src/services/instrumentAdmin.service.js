/**
 * instrumentAdmin.service.js — enabling and disabling an instrument.
 *
 * Disabling is not one flag. Admin is really answering four questions, and the
 * combinations are all legitimate:
 *
 *   Can new orders open here?      → tradingEnabled   (always false on disable)
 *   Keep ingesting prices?         → marketDataEnabled
 *   Show it in browse/search?      → userVisible
 *   What about positions already open? → FORCE_CLOSE | KEEP_OPEN
 *
 * Two rules run through everything here:
 *
 *   A user is never trapped. Disabling blocks OPENING exposure only. Closing
 *   stays available through the normal execution path even when the instrument
 *   is hidden from browse — the visibility filter re-admits any symbol the user
 *   still holds. Hiding is presentation; it must not become a lock.
 *
 *   Nothing is destroyed. Disabling never deletes an instrument, its price
 *   history, or a position. Stopping market data stops INGESTION; stored
 *   candles and prices stay exactly as they are, so re-enabling resumes rather
 *   than rebuilds.
 *
 * And one boundary: disabling reaches only what this platform executes. Orders
 * living in a user's own broker account are left working, counted separately
 * and announced to their owners rather than marked cancelled here — see
 * INTERNAL_ONLY below for why that is the safe answer and not the lazy one.
 *
 * Every step is idempotent: order cancellation is a status-guarded updateMany,
 * position closes take an atomic OPEN → CLOSING claim, and flag writes are
 * plain sets. Running disable twice does the work once.
 */
const mongoose = require('mongoose');
const Instrument = require('../models/Instrument');
const Order = require('../models/Order');
const Position = require('../models/Position');
// Notification rows are written through notificationService (persist + push),
// not the model directly — see the broker-order notice in disableInstrument.
const { AuditLog } = require('../models/index');
const orderRouter = require('./orderRouter.service');
const { ORDER_STATUS, POSITION_STATUS } = require('../config/constants');
const { AppError } = require('../utils/errors');

// Orders that still have unfilled quantity and could execute later. These are
// what "cancel pending orders" means — a FILLED order is history, not a risk.
const LIVE_ORDER_STATUSES = [ORDER_STATUS.PENDING, ORDER_STATUS.PARTIALLY_FILLED];

// ─── WHAT DISABLING DOES NOT TOUCH ───────────────────────────────────────
//
// A live order with `broker` set is not resting on this platform. It is live in
// the user's OWN broker account, at a real exchange, against their own money;
// this row is only the mirror orderReconciliation.service keeps in step with
// the broker's truth. So the cancel sweep excludes it — and that is a decision,
// not an omission:
//
//   Cancelling it platform-side is the one thing we must not do. The cancel
//   cannot reach the broker, so the order keeps working and can still fill,
//   while this row reads CANCELLED and its owner has been told their order is
//   gone. Reconciliation then writes the broker's fill back onto a cancelled
//   row. Doing nothing is strictly better than that.
//
//   Cancelling it AT the broker is not ours to decide. Disabling a symbol is a
//   decision about THIS platform's book; it is not a mandate to reach into
//   someone's brokerage account and pull a live order they placed with their
//   own money. (No path exists for it either — these rows carry no OrderSync
//   record, so brokerOrder.service.cancelOrder cannot even find them.)
//
// So they are left exactly as they are, their owners are told so in their own
// notification, and they are counted separately in the impact modal, the audit
// row and the result — so admin sees the real blast radius instead of a
// cancellation number quietly padded with orders nobody cancelled.
//
// That honours both rules at the top of this file: nothing is destroyed, and
// nobody is trapped — the order stays manageable where it actually lives.
//
// `broker` is the only safe discriminator: stamped by brokerExecution.service
// and nothing else, indexed, and null (or absent, which this same predicate
// matches) on every internal order including rows written before the field
// existed. Do NOT narrow it to executionMode/routing — an INTERNAL order routed
// A-book to our LP carries A_BOOK/EXTERNAL too, and those MUST still be
// cancelled here.
//
// Positions need no equivalent guard: a broker position is never a Position row
// (it is fetched live and shaped by unifiedPortfolio._toUnifiedPosition into a
// DTO), so the Position queries below are internal-only already.
const INTERNAL_ONLY = { broker: null };
const BROKER_RESIDENT = { broker: { $ne: null } };

let _broadcaster = null;
const setBroadcaster = (b) => { _broadcaster = b; };
const _notify = (userId, channel, data) => {
  if (_broadcaster) { try { _broadcaster.notifyUser(String(userId), channel, data); } catch (_) { /* non-fatal */ } }
};

/** Resolve an instrument by symbol or id, or fail with a clear 404. */
async function _find(symbolOrId) {
  const q = mongoose.isValidObjectId(symbolOrId)
    ? { _id: symbolOrId }
    : { symbol: String(symbolOrId || '').toUpperCase() };
  const inst = await Instrument.findOne(q);
  if (!inst) throw new AppError(`Instrument ${symbolOrId} not found`, 404, 'INSTRUMENT_NOT_FOUND');
  return inst;
}

/**
 * What disabling this instrument would affect right now. Shown in the admin
 * confirmation modal so the decision is made against real numbers, not a guess.
 *
 * `pendingOrders` is the number that will actually be CANCELLED, so it counts
 * internal orders only; `brokerOrders` is the number that will be left working
 * at their own brokers. Splitting them is the whole point of the modal — a
 * single total would promise a cancellation for orders nobody can cancel.
 * See INTERNAL_ONLY.
 */
async function getImpact(symbolOrId) {
  const inst = await _find(symbolOrId);
  const [openPositions, pendingOrders, brokerOrders, affectedUsers] = await Promise.all([
    Position.countDocuments({ instrumentId: inst._id, status: POSITION_STATUS.OPEN }),
    Order.countDocuments({ ...INTERNAL_ONLY, instrumentId: inst._id, status: { $in: LIVE_ORDER_STATUSES } }),
    Order.countDocuments({ ...BROKER_RESIDENT, instrumentId: inst._id, status: { $in: LIVE_ORDER_STATUSES } }),
    Position.distinct('userId', { instrumentId: inst._id, status: POSITION_STATUS.OPEN }),
  ]);
  return {
    symbol: inst.symbol,
    name: inst.name,
    openPositions,
    pendingOrders,
    brokerOrders,
    affectedUsers: affectedUsers.length,
    tradingEnabled: inst.tradingEnabled !== false,
    marketDataEnabled: inst.marketDataEnabled !== false,
    userVisible: inst.userVisible !== false,
  };
}

/**
 * Cancel every live INTERNAL order on an instrument and give the locked margin
 * back. Broker-resident orders are deliberately not touched — see INTERNAL_ONLY
 * and _brokerLiveOrders.
 *
 * Status-guarded so a concurrent fill wins the race rather than being undone,
 * and so a second disable finds nothing left to cancel. Margin is released per
 * order for the UNFILLED remainder only — releasing the whole lock on a
 * partially filled order would hand back margin that is still backing the
 * filled part. Mirrors the user-facing cancel path in orderController.
 */
async function _cancelLiveOrders(inst, reason) {
  const orders = await Order.find({
    ...INTERNAL_ONLY, // a broker order rests AT the broker — see INTERNAL_ONLY
    instrumentId: inst._id,
    status: { $in: LIVE_ORDER_STATUSES },
  });

  const cancelled = [];
  for (const order of orders) {
    // Atomic claim: only cancel while it is still live. INTERNAL_ONLY is
    // repeated here so the predicate sits on the WRITE and not only on the read
    // that fed this loop — the loop awaits a wallet release per order, so the
    // snapshot above is stale by the time most of these claims run, and this is
    // the single statement that could stamp CANCELLED on a live broker order.
    const claimed = await Order.findOneAndUpdate(
      { _id: order._id, ...INTERNAL_ONLY, status: { $in: LIVE_ORDER_STATUSES } },
      { $set: { status: ORDER_STATUS.CANCELLED, cancellationReason: reason } },
      { new: true }
    );
    if (!claimed) continue; // filled or cancelled in between — leave it alone

    // releaseUnfilledMargin, not a hand-rolled release. It is the only one that
    // sets `order.marginReleased`, and without that latch this order stays
    // eligible for release forever: any later terminal transition — the cancel
    // controller, the instrument-disable sweep, a worker retry — sees an
    // unflagged order with lockedMargin still on it and pays the same money
    // out a second time. It is also idempotent and never throws, so a failed
    // release leaves the money for scripts/audit-locked-margin.js instead of
    // resurrecting an order that IS cancelled.
    //
    // `claimed` rather than `order`: the helper saves the document, and `order`
    // is the pre-claim snapshot — saving that one would write PENDING back over
    // the CANCELLED the claim just stamped.
    await require('./orderMargin.service').releaseUnfilledMargin(claimed, reason);
    cancelled.push({ orderId: order._id, userId: order.userId });
  }
  return cancelled;
}

/**
 * The live orders on this instrument that the sweep above deliberately left
 * alone, because they are working in their owners' own broker accounts.
 *
 * Read, never written: this exists so those owners can be told the truth and so
 * the count reaches the audit row. Leaving them out of BOTH would make the
 * omission indistinguishable from the bug it replaced. See INTERNAL_ONLY.
 */
async function _brokerLiveOrders(inst) {
  return Order.find({
    ...BROKER_RESIDENT,
    instrumentId: inst._id,
    status: { $in: LIVE_ORDER_STATUSES },
  }).select('_id userId broker').lean();
}

/**
 * Close every open position on an instrument through the normal execution
 * path, so P&L, wallet, margin and the trade/order records are produced by the
 * same code that handles an ordinary close. No special-case accounting here.
 */
async function _forceClosePositions(inst, reason) {
  const positions = await Position.find({ instrumentId: inst._id, status: POSITION_STATUS.OPEN });
  const closed = [];

  for (const p of positions) {
    // Atomic OPEN → CLOSING claim: if the user or a worker closed it first,
    // skip rather than submit a second closing order.
    const claimed = await Position.findOneAndUpdate(
      { _id: p._id, status: POSITION_STATUS.OPEN, settled: { $ne: true } },
      { $set: { status: POSITION_STATUS.CLOSING, closeReason: 'INSTRUMENT_DISABLED_FORCE_CLOSE' } },
      { new: true }
    );
    if (!claimed) continue;

    const closingOrder = await Order.create({
      userId: p.userId,
      accountId: p.accountId,
      instrumentId: p.instrumentId,
      symbol: p.symbol,
      side: p.side === 'BUY' ? 'SELL' : 'BUY',
      positionSide: p.positionSide || (p.side === 'BUY' ? 'LONG' : 'SHORT'),
      type: 'MARKET',
      quantity: p.quantity,
      leverage: p.leverage,
      status: ORDER_STATUS.PENDING,
      closeOnly: true,
      reduceOnly: true,
    });

    try {
      await orderRouter.routeOrder({ order: closingOrder, userId: p.userId });
      closed.push({ positionId: p._id, userId: p.userId, symbol: p.symbol });
      _notify(p.userId, 'notifications', {
        type: 'INSTRUMENT_DISABLED_FORCE_CLOSE',
        symbol: p.symbol,
        message: `${p.symbol} was disabled — your open position was closed at market.`,
      });
    } catch (e) {
      // Put it back so the position isn't stranded in CLOSING forever.
      await Position.updateOne(
        { _id: p._id, status: POSITION_STATUS.CLOSING, settled: { $ne: true } },
        { $set: { status: POSITION_STATUS.OPEN } }
      );
      console.error(`[instrumentAdmin] force-close failed for position ${p._id}:`, e.message);
    }
  }
  return closed;
}

/** One audit row per admin action, with before/after and the blast radius. */
async function _audit({ adminId, adminRole, action, inst, before, after, reason, counts, ip }) {
  try {
    await AuditLog.create({
      actorId: adminId,
      actorRole: adminRole || 'ADMIN',
      action,
      targetType: 'INSTRUMENT',
      targetId: String(inst._id),
      metadata: { symbol: inst.symbol, before, after, reason: reason || null, ...counts },
      ip: ip || null,
    });
  } catch (e) {
    console.error('[instrumentAdmin] audit write failed:', e.message);
  }
}

const _snapshot = (i) => ({
  tradingEnabled: i.tradingEnabled !== false,
  marketDataEnabled: i.marketDataEnabled !== false,
  userVisible: i.userVisible !== false,
});

/**
 * Disable trading on an instrument.
 *
 * @param {object}  p
 * @param {string}  p.symbolOrId
 * @param {'FORCE_CLOSE'|'KEEP_OPEN'} [p.openPositionAction='KEEP_OPEN']
 * @param {boolean} [p.continueMarketData=true]  keep ingesting prices
 * @param {boolean} [p.showToUsers=true]         keep visible in browse/search
 * @param {string}  [p.reason]
 * @param {object}  p.admin  { id, role, ip }
 */
async function disableInstrument({
  symbolOrId,
  openPositionAction = 'KEEP_OPEN',
  continueMarketData = true,
  showToUsers = true,
  reason,
  admin = {},
}) {
  if (!['FORCE_CLOSE', 'KEEP_OPEN'].includes(openPositionAction)) {
    throw new AppError('openPositionAction must be FORCE_CLOSE or KEEP_OPEN', 400, 'INVALID_ACTION');
  }
  const inst = await _find(symbolOrId);
  const before = _snapshot(inst);

  // Flags FIRST. Until tradingEnabled is false, orders can still arrive while
  // we are cancelling and closing — the router reads this on every order, so
  // flipping it up front closes the window instead of racing it.
  await Instrument.updateOne(
    { _id: inst._id },
    {
      $set: {
        tradingEnabled: false,
        marketDataEnabled: !!continueMarketData,
        userVisible: !!showToUsers,
        'disabledMeta.at': new Date(),
        'disabledMeta.by': admin.id || null,
        'disabledMeta.reason': reason || null,
        'disabledMeta.openPositionAction': openPositionAction,
      },
    }
  );

  const cancelledOrders = await _cancelLiveOrders(inst, 'INSTRUMENT_DISABLED');
  // Read AFTER the sweep, so anything that reached a terminal state meanwhile
  // is already out of the count. These are NOT cancelled — see INTERNAL_ONLY.
  const brokerOrders = await _brokerLiveOrders(inst);
  const closedPositions = openPositionAction === 'FORCE_CLOSE'
    ? await _forceClosePositions(inst, 'INSTRUMENT_DISABLED_FORCE_CLOSE')
    : [];

  // Tell everyone who lost a pending order, and (on KEEP_OPEN) everyone still
  // holding — they need to know the exit is still open to them.
  const notified = new Set();
  for (const c of cancelledOrders) {
    if (notified.has(String(c.userId))) continue;
    notified.add(String(c.userId));
    _notify(c.userId, 'notifications', {
      type: 'INSTRUMENT_DISABLED',
      symbol: inst.symbol,
      message: `${inst.symbol} trading is disabled — your pending order(s) were cancelled.`,
    });
  }
  // Broker-order owners get their OWN notice, tracked in a separate set rather
  // than folded into the loop above: the two messages say opposite things
  // ("cancelled" vs "still live"), and one user can easily hold one of each on
  // this symbol. Collapsing them would tell someone their broker order was
  // cancelled — exactly the lie this whole change removes.
  //
  // PERSISTED, unlike the cancel notice above, because here it is the only
  // signal that will ever exist. A cancelled internal order tells its own story
  // whether or not the push lands — the row reads CANCELLED and the margin is
  // back in the wallet. A broker order left alive changes NOTHING on any
  // screen: it was live before this ran and it is live after. So if the notice
  // is missed, the user is simply never told that the platform stopped managing
  // a real order that can still fill — and "we left it working and said so" is
  // the entire justification for not cancelling it (see INTERNAL_ONLY).
  //
  // _notify is a bare websocket push, which misses that in two ways: an offline
  // user (or one who merely reloads) gets nothing, and the client keys live
  // pushes by `srv:<_id>`, so an _id-less broadcast lands as `srv:undefined`
  // and is discarded as a duplicate of the last such push in that session.
  // notificationService writes the Notification row AND pushes it with its id,
  // so it survives both.
  const notificationService = require('./notificationService');
  const brokerNotified = new Set();
  for (const o of brokerOrders) {
    if (brokerNotified.has(String(o.userId))) continue;
    brokerNotified.add(String(o.userId));
    try {
      await notificationService.sendToUser(o.userId, {
        // 'ORDER' is the client's category for the Trading tab; the specific
        // reason travels in data, where it stays machine-readable.
        type: 'ORDER',
        title: `${inst.symbol} disabled — your ${o.broker} order is still live`,
        message: `${inst.symbol} trading is disabled here, but your order at ${o.broker} was NOT cancelled — `
          + `it is still live at your broker and can still fill. Manage it in your ${o.broker} account.`,
        status: 'warning',
        data: { reason: 'INSTRUMENT_DISABLED_BROKER_ORDER_LIVE', symbol: inst.symbol, broker: o.broker },
      });
    } catch (e) {
      // Flags are already flipped and the internal orders already cancelled, so
      // a failed notice must not abort the disable half-done. Dropped from the
      // set so notifiedUsers stays an honest count and a second order for the
      // same user retries. Loud: someone is now uninformed about a live
      // real-money order.
      brokerNotified.delete(String(o.userId));
      console.error(`[instrumentAdmin] broker-order notice failed for user ${o.userId}:`, e.message);
    }
  }
  for (const uid of brokerNotified) notified.add(uid);
  if (openPositionAction === 'KEEP_OPEN') {
    const holders = await Position.distinct('userId', { instrumentId: inst._id, status: POSITION_STATUS.OPEN });
    for (const uid of holders) {
      if (notified.has(String(uid))) continue;
      notified.add(String(uid));
      _notify(uid, 'notifications', {
        type: 'INSTRUMENT_DISABLED',
        symbol: inst.symbol,
        message: `${inst.symbol} trading is disabled. Your open position stays open and you can still close it.`,
      });
    }
  }

  const after = {
    tradingEnabled: false,
    marketDataEnabled: !!continueMarketData,
    userVisible: !!showToUsers,
  };
  await _audit({
    adminId: admin.id, adminRole: admin.role, action: 'INSTRUMENT_DISABLED', inst, before, after, reason,
    ip: admin.ip,
    counts: {
      openPositionAction,
      cancelledOrders: cancelledOrders.length,
      // On the audit row as well as the result: "we disabled X and cancelled 4"
      // is a different fact from "…and left 2 live at brokers", and only the
      // audit row survives to be read back months later.
      brokerOrdersLeftOpen: brokerOrders.length,
      forceClosedPositions: closedPositions.length,
      notifiedUsers: notified.size,
    },
  });

  return {
    symbol: inst.symbol,
    ...after,
    openPositionAction,
    cancelledOrders: cancelledOrders.length,
    brokerOrdersLeftOpen: brokerOrders.length,
    forceClosedPositions: closedPositions.length,
    notifiedUsers: notified.size,
  };
}

/**
 * Re-enable an instrument.
 *
 * Restores trading, market-data ingestion and visibility. Nothing is recreated:
 * the same document, its history and its per-instrument configuration
 * (leverage/volume overrides, routing, precision) are exactly as they were —
 * which is the whole reason disable never deleted anything.
 */
async function enableInstrument({ symbolOrId, reason, admin = {} }) {
  const inst = await _find(symbolOrId);
  const before = _snapshot(inst);

  await Instrument.updateOne(
    { _id: inst._id },
    {
      $set: {
        isActive: true,
        tradingEnabled: true,
        marketDataEnabled: true, // ingestion resumes; feeds pick it up next cycle
        userVisible: true,
        'disabledMeta.at': null,
        'disabledMeta.by': null,
        'disabledMeta.reason': null,
        'disabledMeta.openPositionAction': null,
      },
    }
  );

  const after = { tradingEnabled: true, marketDataEnabled: true, userVisible: true };
  await _audit({
    adminId: admin.id, adminRole: admin.role, action: 'INSTRUMENT_ENABLED', inst, before, after, reason,
    ip: admin.ip, counts: {},
  });

  return { symbol: inst.symbol, ...after };
}

/**
 * Change one flag without running the full disable workflow — e.g. turn market
 * data back on for an instrument that stays untradable, or unhide one.
 * Trading cannot be switched on here: enabling trading is enableInstrument().
 */
async function updateFlags({ symbolOrId, marketDataEnabled, userVisible, reason, admin = {} }) {
  const inst = await _find(symbolOrId);
  const before = _snapshot(inst);
  const $set = {};
  if (marketDataEnabled !== undefined) $set.marketDataEnabled = !!marketDataEnabled;
  if (userVisible !== undefined) $set.userVisible = !!userVisible;
  if (!Object.keys($set).length) return { symbol: inst.symbol, ...before };

  await Instrument.updateOne({ _id: inst._id }, { $set });
  const after = { ...before, ...$set };
  await _audit({
    adminId: admin.id,
    adminRole: admin.role,
    action: marketDataEnabled !== undefined ? 'INSTRUMENT_MARKET_DATA_CHANGED' : 'INSTRUMENT_VISIBILITY_CHANGED',
    inst, before, after, reason, ip: admin.ip, counts: {},
  });
  return { symbol: inst.symbol, ...after };
}

module.exports = {
  setBroadcaster,
  getImpact,
  disableInstrument,
  enableInstrument,
  updateFlags,
  LIVE_ORDER_STATUSES,
};
