/**
 * Background worker that runs every few seconds to:
 *   1. Trigger STOP orders when their stopPrice is crossed
 *   2. Update unrealized PnL on open positions (for snapshots)
 *   3. Detect margin-call and stop-out conditions
 *   4. Auto-liquidate positions on stop-out (largest losing first)
 *   5. Auto-close positions when SL or TP is hit
 *
 * Single-process MVP. For production, run this as a separate worker process
 * with leader election if you scale the API horizontally.
 */
const Order = require('../models/Order');
const Position = require('../models/Position');
const Instrument = require('../models/Instrument');
const TradingAccount = require('../models/TradingAccount');
const Trade = require('../models/Trade');
const MarginCall = require('../models/MarginCall');
const { Notification } = require('../models/index');
const matchingEngine = require('../matching-engine/MatchingEngine');
const orderRouter = require('./orderRouter.service');
const riskService = require('./riskService');

// Worker-triggered orders (STOP fires, LIMIT fills, SL/TP closes, stop-out
// liquidations) should respect the per-account bookType just like manual
// orders. _submit() routes through orderRouter.
//
// Fallback policy: silent fallback to direct engine submit is ONLY safe for
// pure B-book accounts (which would have ended up there anyway). For A/HYBRID
// accounts a routing failure means we couldn't reach the LP — falling back
// to internal execution would mis-route the trade and stamp the wrong
// executionSource. In that case we mark the order REJECTED, leave the caller
// to roll back position state on the next tick, and propagate the error.
//
// A REFUSAL is not a routing failure. When routeOrder (or the hedging check
// below) refuses an OPENING order for a business reason — an AppError with a
// 4xx status: account blocked / inactive / stopped out, trading disabled on
// the account or the symbol, security under ban, symbol blocked for the user,
// daily or lifetime volume cap, hedging — the B-book fallback used to send the
// order straight to the engine anyway, so a triggered pending order skipped
// every one of those checks. Such an order is now REJECTED with the reason,
// its locked margin released and the client told (_refuseTriggeredOrder).
// Close-only / reduce-only orders and forced (liquidation-priced) fills keep
// the old behaviour: they are meant to get through.
const _isCloseOrForced = (order) => !!(order && (order.closeOnly || order.reduceOnly || order.forcedFillPrice));
const _isBusinessRefusal = (err) => {
  if (!err) return false;
  const { AppError } = require('../utils/errors');
  const status = Number(err.statusCode);
  return (err instanceof AppError || err.isOperational === true) && status >= 400 && status < 500;
};

/** Hedging (Trading Rules → blockHedging), for an opening order that has just triggered. */
const _assertNoHedgeAtTrigger = async (order) => {
  const account = await TradingAccount.findById(order.accountId).select('tenantId').lean();
  if (!account) return; // routeOrder answers ACCOUNT_NOT_FOUND
  await require('./tradingRules.service').assertNoHedge({
    accountId: order.accountId,
    symbol: order.symbol,
    side: order.side,
    isReducing: false,
    tenantId: account.tenantId || null,
  });
};

/**
 * REJECT a triggered order that was refused, with the refusal as its reason.
 * Status-guarded (a user cancel or a fill that won the race is left alone);
 * the margin it locked at placement is released through the one latched
 * helper, as cancelLiveOrders does. Never throws.
 */
const _refuseTriggeredOrder = async (order, err) => {
  try {
    const reason = String(err.message || 'Order refused').slice(0, 300);
    const claimed = await Order.findOneAndUpdate(
      { _id: order._id, ...INTERNAL_ONLY, status: { $in: [ORDER_STATUS.PENDING, ORDER_STATUS.PARTIALLY_FILLED] } },
      { $set: { status: ORDER_STATUS.REJECTED, rejectionReason: reason } },
      { new: true }
    );
    // routeOrder's own REJECT path (ROUTING_REJECTED) has already saved and released.
    if (!claimed && order.status !== ORDER_STATUS.REJECTED) return;
    if (claimed) {
      order.status = ORDER_STATUS.REJECTED;
      order.rejectionReason = reason;
      await require('./orderMargin.service').releaseUnfilledMargin(claimed, `Refused at trigger (${err.code || 'REFUSED'})`);
    }
    notifyUser(String(order.userId), 'orders', {
      event: 'ORDER_REJECTED',
      orderId: String(order._id),
      symbol: order.symbol,
      code: err.code || null,
      reason,
    });
    try {
      await Notification.create({
        userId: order.userId,
        type: 'TRADE',
        title: `${order.symbol} order not executed`,
        message: `Your pending ${order.side} order on ${order.symbol} reached its price but was not executed: ${reason}`,
        channels: ['IN_APP'],
      });
    } catch (_) { /* the rejection stands even if the bell entry fails */ }
  } catch (e) {
    console.error(`[worker] could not reject refused order ${order && order._id}:`, e.message);
  }
};

const _submit = async (order) => {
  try {
    if (!_isCloseOrForced(order)) await _assertNoHedgeAtTrigger(order);
    const { settledOrder } = await orderRouter.routeOrder({ order, userId: order.userId });
    return settledOrder;
  } catch (err) {
    if (!_isCloseOrForced(order) && _isBusinessRefusal(err)) {
      console.warn(`[worker] order ${order._id} refused at trigger (${err.code || err.statusCode}): ${err.message}`);
      await _refuseTriggeredOrder(order, err);
      throw err;
    }
    const TradingAccount = require('../models/TradingAccount');
    const { BOOK_TYPE } = require('../config/constants');
    const account = await TradingAccount.findById(order.accountId).lean();
    const bookType = account?.bookType || BOOK_TYPE.B_BOOK;
    if (bookType === BOOK_TYPE.B_BOOK) {
      console.warn(`[worker] orderRouter failed for B-book order ${order._id}: ${err.message} — falling back to engine`);
      return matchingEngine.submit(order);
    }
    console.error(`[worker] orderRouter failed for ${bookType} order ${order._id}: ${err.message} — refusing internal fallback`);
    order.status = ORDER_STATUS.REJECTED;
    order.rejectionReason = `Worker route failed: ${err.message}`;
    try { await order.save(); } catch (_) {}
    // This path throws, so routeOrder's own cleanup never runs for it.
    try {
      await require('./orderMargin.service').releaseUnfilledMargin(order, 'Worker route failed');
    } catch (_) { /* reconciliation sweep is the backstop */ }
    throw err;
  }
};
const { add, sub, mul, div, gt, lt, gte, lte, eq, D } = require('../utils/decimal');
const { ORDER_STATUS, ORDER_TYPE, POSITION_STATUS } = require('../config/constants');

// ─── INTERNAL-ONLY SWEEP FILTER ──────────────────────────────────────────
//
// Every sweep in this file touches an Order row in one of three ways: it
// SUBMITS it to the internal matching engine, it CANCELS it platform-side, or
// it REWRITES its price/quantity. All three are wrong for an order that lives
// in the user's OWN broker account: that order is already resting on a real
// exchange and this process is not what executes, cancels or amends it.
// Filling a resting broker LIMIT on the internal engine hands the user the same
// exposure twice — once for real at the broker, once wallet-funded here — off a
// single click, with no error anywhere to say so.
//
// `broker` is the ONLY safe discriminator. brokerExecution.service stamps it on
// every relayed order and nothing else sets it, so it is null (or absent, which
// this same predicate matches) on every internal order, including rows written
// before the field existed. It is indexed, so the exclusion is free.
//
// Do NOT "tighten" this with executionMode/routing: an INTERNAL order routed
// A-book to our LP also carries executionMode=A_BOOK and routing=EXTERNAL, and
// those orders must keep being swept here. Only `broker` separates the venues.
//
// Nothing is stranded by the exclusion. Broker orders are owned by
// services/broker/orderReconciliation.service — a websocket push plus a polling
// sweep keyed on the exact mirror of this filter ({ broker: { $ne: null } }) —
// which writes the broker's own truth (fill, partial, cancel, reject) back into
// the same Order row; cancels go out via broker/brokerOrder.service, never via
// orderRouter. So a broker order that looks "stuck" here is a bug in THAT path.
// Removing this filter to chase one re-creates the double fill.
//
// Positions need no equivalent guard: a broker position is never a Position row
// (it is fetched live and shaped by unifiedPortfolio._toUnifiedPosition into a
// DTO), so the Position-driven sweeps below are internal-only already.
const INTERNAL_ONLY = { broker: null };

let broadcaster = null;
let running = false;

const setBroadcaster = (b) => {
  broadcaster = b;
};

const notifyUser = (userId, channel, data) => {
  if (broadcaster) broadcaster.notifyUser(userId, channel, data);
};

/**
 * Check pending STOP orders. If the stopPrice has been crossed by lastPrice,
 * convert the order to MARKET and send it to the matching engine.
 */
const triggerStopOrders = async () => {
  // Only consider stops that haven't fired yet. triggeredAt=null is the gate.
  const stopOrders = await Order.find({
    ...INTERNAL_ONLY, // a broker STOP rests AT the broker — see INTERNAL_ONLY
    type: ORDER_TYPE.STOP,
    status: ORDER_STATUS.PENDING,
    triggeredAt: null,
  }).limit(200);

  for (const order of stopOrders) {
    const inst = await Instrument.findById(order.instrumentId).lean();
    if (!inst || !inst.lastPrice) continue;
    // Staleness guard: a frozen feed can otherwise fire stops at an outdated
    // tick. 60s matches the slowest data feed cadence we run.
    if (inst.lastPriceUpdatedAt && Date.now() - new Date(inst.lastPriceUpdatedAt).getTime() > 60_000) continue;
    const lastPrice = inst.lastPrice;

    // For trigger evaluation we use the side-appropriate quote — a BUY
    // STOP fires when the ask reaches the trigger (that's what you'd pay),
    // and a SELL STOP fires when the bid reaches the trigger (that's what
    // you'd receive). lastPrice ≈ mid was an approximation that fired
    // stops slightly early/late depending on spread direction.
    const last = Number(lastPrice);
    const half = Number(inst.spreadValue || 0) / 2;
    const ask = inst.spreadType === 'PERCENTAGE' ? last * (1 + half) : last + half;
    const bid = inst.spreadType === 'PERCENTAGE' ? last * (1 - half) : last - half;

    // BUY STOP triggers when ask >= stopPrice (breakout up)
    // SELL STOP triggers when bid <= stopPrice (breakdown)
    const triggered =
      (order.side === 'BUY' && gte(String(ask), order.stopPrice)) ||
      (order.side === 'SELL' && lte(String(bid), order.stopPrice));

    if (triggered) {
      // Mark as fired BEFORE submitting so a concurrent tick can't double-submit.
      // Keep type=STOP for the audit trail; matching engine reads price/stopPrice
      // to decide STOP-MARKET vs STOP-LIMIT execution.
      order.triggeredAt = new Date();
      order.triggeredPrice = String(lastPrice);
      await order.save();
      try {
        await _submit(order);
        notifyUser(String(order.userId), 'orders', {
          event: 'STOP_TRIGGERED',
          orderId: String(order._id),
          symbol: order.symbol,
          stopPrice: order.stopPrice,
          triggerPrice: lastPrice,
        });
      } catch (e) {
        // If the engine throws, clear triggeredAt so the next tick can retry —
        // pre-fix the stamped triggeredAt would permanently disqualify the
        // order from re-evaluation, leaving it stuck PENDING forever.
        try {
          await Order.updateOne(
            { _id: order._id, status: ORDER_STATUS.PENDING },
            { $set: { triggeredAt: null, triggeredPrice: null } }
          );
        } catch (_) { /* best-effort */ }
        console.error('[Worker] STOP trigger failed:', e.message);
      }
    }
  }
};

/**
 * Check pending LIMIT orders. If the market has crossed the limit price
 * (ask <= BUY limit, OR bid >= SELL limit), submit the order to the engine
 * which then fills at the favorable price.
 *
 * Pre-fix LIMIT orders went straight to the engine on placement, where the
 * B-book / external fallback paths filled them at last price regardless of
 * the limit constraint. Now placeOrder() saves LIMITs as PENDING and this
 * worker tick is the only path that submits them — guaranteeing the limit
 * condition is honored before a position is opened.
 */
const triggerLimitOrders = async () => {
  // PENDING + no triggeredAt yet = waiting for price to cross.
  const limitOrders = await Order.find({
    ...INTERNAL_ONLY, // a broker LIMIT rests AT the broker — see INTERNAL_ONLY
    type: ORDER_TYPE.LIMIT,
    status: ORDER_STATUS.PENDING,
    triggeredAt: null,
  }).limit(200);

  if (!limitOrders.length) return;

  // Cache instruments per symbol so we don't fetch the same one N times.
  const symbolCache = new Map();
  const fetchInst = async (id) => {
    const key = String(id);
    if (symbolCache.has(key)) return symbolCache.get(key);
    const inst = await Instrument.findById(id).lean();
    symbolCache.set(key, inst || null);
    return inst;
  };

  for (const order of limitOrders) {
    const inst = await fetchInst(order.instrumentId);
    if (!inst || !inst.lastPrice) continue;
    // Staleness guard — same 60s window the STOP trigger uses.
    if (inst.lastPriceUpdatedAt && Date.now() - new Date(inst.lastPriceUpdatedAt).getTime() > 60_000) continue;

    const last = Number(inst.lastPrice);
    const spread = Number(inst.spreadValue || 0);
    const half = spread / 2;
    const ask = inst.spreadType === 'PERCENTAGE' ? last * (1 + half) : last + half;
    const bid = inst.spreadType === 'PERCENTAGE' ? last * (1 - half) : last - half;
    const limitPx = Number(order.price);

    // BUY LIMIT triggers when ask drops to or below the limit (buyer's
    // entry condition met). SELL LIMIT triggers when bid rises to or
    // above the limit. Equality counts so on-the-dot prints fire too.
    const triggered =
      (order.side === 'BUY' && Number.isFinite(ask) && ask <= limitPx) ||
      (order.side === 'SELL' && Number.isFinite(bid) && bid >= limitPx);

    if (!triggered) continue;

    // Stamp triggeredAt BEFORE submitting so a concurrent tick can't
    // double-submit. Cleared on engine failure so the next tick can retry.
    order.triggeredAt = new Date();
    order.triggeredPrice = String(last);
    await order.save();
    try {
      await _submit(order);
      notifyUser(String(order.userId), 'orders', {
        event: 'LIMIT_TRIGGERED',
        orderId: String(order._id),
        symbol: order.symbol,
        limitPrice: order.price,
        triggerPrice: last,
      });
    } catch (e) {
      try {
        await Order.updateOne(
          { _id: order._id, status: ORDER_STATUS.PENDING },
          { $set: { triggeredAt: null, triggeredPrice: null } }
        );
      } catch (_) { /* best-effort */ }
      console.error('[Worker] LIMIT trigger failed:', e.message);
    }
  }
};

/**
 * Check open positions for SL/TP hits on the server's Buyer / Seller price.
 * Closes the position via opposite-side market order.
 *
 * The terms: "all High, Low, BID and SL executions are processed strictly
 * according to the server's Buyer/Seller prices". A BUY position is closed by
 * selling, so its SL / TP are judged at the BID; a SELL position at the ASK —
 * the same bid/ask derivation the pending-order triggers above use
 * (utils/quotes; lastPrice is the mid). The closing order is pinned to the mid
 * that triggered it (forcedFillPrice), so the engine's half-spread puts the
 * fill on exactly the bid / ask the level was judged at, not wherever the
 * mark drifted to before execution.
 */
const checkSlTp = async () => {
  const { sideQuotes } = require('../utils/quotes');
  const positions = await Position.find({
    status: POSITION_STATUS.OPEN,
    $or: [{ stopLoss: { $ne: null } }, { takeProfit: { $ne: null } }],
  });

  for (const pos of positions) {
    const inst = await Instrument.findById(pos.instrumentId).lean();
    if (!inst || !inst.lastPrice) continue;
    const quote = sideQuotes(inst);
    if (!quote) continue;
    const price = pos.side === 'BUY' ? quote.bid : quote.ask;

    let shouldClose = false;
    let reason = null;

    if (pos.side === 'BUY') {
      if (pos.stopLoss && lte(price, pos.stopLoss)) (shouldClose = true), (reason = 'STOP_LOSS');
      else if (pos.takeProfit && gte(price, pos.takeProfit)) (shouldClose = true), (reason = 'TAKE_PROFIT');
    } else {
      if (pos.stopLoss && gte(price, pos.stopLoss)) (shouldClose = true), (reason = 'STOP_LOSS');
      else if (pos.takeProfit && lte(price, pos.takeProfit)) (shouldClose = true), (reason = 'TAKE_PROFIT');
    }

    if (shouldClose) {
      // Atomic OPEN → CLOSING claim — same idempotency guard the manual
      // close controller uses. If two consecutive ticks evaluate the same
      // SL/TP at the same time, only one wins this update and proceeds.
      // Also stamps closeReason so the trade-history view shows the right
      // remark ("PROFIT TAKEN" vs "STOP LOSS HIT").
      const claimed = await Position.findOneAndUpdate(
        { _id: pos._id, status: POSITION_STATUS.OPEN, settled: { $ne: true } },
        { $set: { status: POSITION_STATUS.CLOSING, closeReason: reason } },
        { new: true }
      );
      if (!claimed) continue; // Another tick / manual close beat us — skip.

      // routing + executionSource stamped by orderRouter inside _submit().
      // Hedge mode: positionSide echoes the source so the close targets
      // the right bucket (LONG/SHORT) and doesn't accidentally hit the
      // user's opposite-side position on the same symbol.
      const oppositeSide = pos.side === 'BUY' ? 'SELL' : 'BUY';
      const sourcePositionSide = pos.positionSide || (pos.side === 'BUY' ? 'LONG' : 'SHORT');
      const closingOrder = await Order.create({
        userId: pos.userId,
        accountId: pos.accountId,
        instrumentId: pos.instrumentId,
        symbol: pos.symbol,
        side: oppositeSide,
        positionSide: sourcePositionSide,
        // The mid this decision was made on: the engine fills the SELL that
        // closes a BUY at mid − half-spread (the bid the SL/TP was judged at)
        // and the BUY that closes a SELL at mid + half-spread (the ask).
        forcedFillPrice: String(inst.lastPrice),
        type: 'MARKET',
        quantity: pos.quantity,
        leverage: pos.leverage,
        status: 'PENDING',
        closeOnly: true,
        reduceOnly: true,
      });
      try {
        await _submit(closingOrder);
        notifyUser(String(pos.userId), 'positions', {
          event: reason,
          positionId: String(pos._id),
          symbol: pos.symbol,
          price,
        });
      } catch (e) {
        // Engine failed — release the CLOSING claim so the next tick can retry.
        await Position.updateOne(
          { _id: pos._id, status: POSITION_STATUS.CLOSING, settled: { $ne: true } },
          { $set: { status: POSITION_STATUS.OPEN } }
        );
        console.error('[Worker] SL/TP close failed:', e.message);
      }
    }
  }
};

/**
 * Check every account with open positions for margin call and stop-out (the
 * broker's Trading Rules levels; defaults 50 % and 10 %).
 * On stop-out: liquidate largest losing position first until margin level recovers.
 */
const checkMarginAndStopOut = async () => {
  // Levels are the account's broker's (Trading Rules → stop-out / margin-call
  // level), else the Trading Rules defaults. Resolved once per broker per sweep.
  const tradingRules = require('./tradingRules.service');
  const levelsByTenant = new Map();
  const levelsOf = async (tenantId) => {
    const k = tenantId ? String(tenantId) : '';
    if (!levelsByTenant.has(k)) levelsByTenant.set(k, await tradingRules.levelsFor(tenantId || null));
    return levelsByTenant.get(k);
  };

  // Get all accounts that currently have open positions
  const accountIds = await Position.distinct('accountId', { status: POSITION_STATUS.OPEN });

  for (const accId of accountIds) {
    const account = await TradingAccount.findById(accId);
    if (!account) continue;
    const { callLevel, stopLevel } = await levelsOf(account.tenantId);

    const metrics = await riskService.calculateAccountMetrics(account.userId, accId, account.baseCurrency);
    const lvl = Number(metrics.marginLevel);

    // Live account summary. Nothing else pushed equity or balance, so the UI
    // only ever refreshed on page load — a position could run from +0 to a
    // full drawdown with the header still showing the opening number. These
    // metrics are already computed for the stop-out check, so broadcasting
    // them costs nothing extra, and it happens exactly when it matters: while
    // the account has open positions.
    notifyUser(String(account.userId), 'account', {
      type: 'METRICS',
      accountId: String(accId),
      currency: account.baseCurrency,
      balance: metrics.balance,
      equity: metrics.equity,
      usedMargin: metrics.usedMargin,
      freeMargin: metrics.freeMargin,
      unrealizedPnl: metrics.unrealizedPnl,
      marginLevel: metrics.marginLevel,
      openPositions: metrics.positions.length,
      // So the UI can show STOPPED_OUT and stop rendering a live account.
      status: account.status,
      at: new Date().toISOString(),
    });

    // Use lvl >= 0 (not > 0) so accounts whose equity has collapsed to 0%
    // also get evaluated for stop-out — pre-fix they would silently slip
    // through the gate and never get liquidated.
    if (gt(metrics.usedMargin, '0') && lvl >= 0) {
      // MARGIN CALL
      if (lvl <= callLevel && lvl > stopLevel) {
        // Avoid duplicate calls within 5 minutes
        const recent = await MarginCall.findOne({
          accountId: accId,
          type: 'MARGIN_CALL',
          triggeredAt: { $gt: new Date(Date.now() - 5 * 60 * 1000) },
        });
        if (!recent) {
          await MarginCall.create({
            userId: account.userId,
            accountId: accId,
            type: 'MARGIN_CALL',
            marginLevel: metrics.marginLevel,
            equity: metrics.equity,
            usedMargin: metrics.usedMargin,
            actionTaken: 'NOTIFICATION_SENT',
          });
          await Notification.create({
            userId: account.userId,
            type: 'MARGIN_CALL',
            title: 'Margin Call',
            message: `Account ${account.accountNumber}: margin level at ${Number(metrics.marginLevel).toFixed(1)}%. Contact your Manager to add funds, or close positions.`,
            channels: ['IN_APP', 'EMAIL'],
          });
          notifyUser(String(account.userId), 'notifications', {
            type: 'MARGIN_CALL',
            accountId: String(accId),
            marginLevel: metrics.marginLevel,
          });
          // Email
          try {
            const User = require('../models/User');
            const userDoc = await User.findById(account.userId).select('email tenantId').lean();
            if (userDoc) {
              const emailSvc = require('./emailService');
              await emailSvc.sendMarginCallAlert({
                to: userDoc.email,
                tenantId: userDoc.tenantId,
                accountNumber: account.accountNumber,
                marginLevel: metrics.marginLevel,
              });
            }
          } catch (e) { /* non-fatal */ }
        }
      }

      // WIPEOUT — equity (floating balance) at or below zero.
      //
      // Everything closes, in this pass, regardless of margin level. The
      // partial loop below is wrong here: it closes the largest LOSER and stops
      // as soon as the margin level recovers, which on a hedged book leaves the
      // PROFITABLE leg open. The user then closes that leg by hand and walks
      // away with a gain on an account that was already wiped out — a $300
      // account settled at +$700 that way. Once floating equity hits zero the
      // account is done: no leg of it may survive to be realised later.
      if (lte(metrics.equity, '0')) {
        const closed = await stopOutAccount(account, accId, metrics);
        if (closed.length) {
          await MarginCall.create({
            userId: account.userId,
            accountId: accId,
            type: 'STOP_OUT',
            marginLevel: metrics.marginLevel,
            equity: metrics.equity,
            usedMargin: metrics.usedMargin,
            actionTaken: 'POSITIONS_LIQUIDATED',
            closedPositionIds: closed,
          });
          notifyUser(String(account.userId), 'notifications', {
            type: 'STOP_OUT',
            accountId: String(accId),
            message: `Equity reached zero — all ${closed.length} open position(s) closed.`,
          });
        }
        continue; // this account is settled; skip the partial stop-out below
      }

      // STOP OUT
      // Loop: keep liquidating largest losers until margin level recovers
      // above stopLevel (or we run out of positions). Pre-fix only one
      // position closed per tick, so accounts with multiple losers needed
      // many ticks to recover, during which more drawdown could occur.
      if (lvl <= stopLevel) {
        const closedPositionIds = [];
        const MAX_LIQUIDATIONS_PER_TICK = 10; // bound the loop
        let curLvl = lvl;
        let curMetrics = metrics;
        let iteration = 0;

        while (curLvl <= stopLevel && iteration < MAX_LIQUIDATIONS_PER_TICK) {
          iteration++;
          const positions = await Position.find({ accountId: accId, status: POSITION_STATUS.OPEN });
          if (!positions.length) break;

          let worst = null;
          let worstPnl = null;
          let worstMark = null; // the mark this decision was made on — see below
          for (const p of positions) {
            const inst = await Instrument.findById(p.instrumentId).lean();
            const mark = inst?.lastPrice || p.entryPrice;
            const pnl =
              p.side === 'BUY'
                ? mul(sub(mark, p.entryPrice), p.quantity)
                : mul(sub(p.entryPrice, mark), p.quantity);
            if (worst === null || lt(pnl, worstPnl)) {
              worst = p;
              worstPnl = pnl;
              worstMark = mark;
            }
          }
          if (!worst) break;

          // Atomic OPEN → CLOSING claim. If we lose the race (manual close
          // or SL/TP got there first), skip and re-evaluate.
          const claimed = await Position.findOneAndUpdate(
            { _id: worst._id, status: POSITION_STATUS.OPEN, settled: { $ne: true } },
            { $set: { status: POSITION_STATUS.CLOSING, closeReason: 'MARGIN_STOPOUT' } },
            { new: true }
          );
          if (!claimed) {
            // Recompute and continue — another path may have already closed.
            curMetrics = await riskService.calculateAccountMetrics(account.userId, accId, account.baseCurrency);
            curLvl = Number(curMetrics.marginLevel);
            continue;
          }

          // routing + executionSource stamped by orderRouter inside _submit().
          // Hedge mode: stamp positionSide so margin-stopout closes hit
          // the specific LONG/SHORT bucket and leave the opposite side alone.
          const oppositeSide = worst.side === 'BUY' ? 'SELL' : 'BUY';
          const sourcePositionSide = worst.positionSide || (worst.side === 'BUY' ? 'LONG' : 'SHORT');
          const closingOrder = await Order.create({
            userId: worst.userId,
            accountId: worst.accountId,
            instrumentId: worst.instrumentId,
            symbol: worst.symbol,
            side: oppositeSide,
            positionSide: sourcePositionSide,
            // Book at the mark that made this position the worst loser and put
            // the account under the stop-out level. Without the pin the fill
            // lands wherever the price drifted to between this tick and
            // execution, so the closed result no longer matches the number that
            // triggered the close.
            forcedFillPrice: worstMark ? String(worstMark) : null,
            type: 'MARKET',
            quantity: worst.quantity,
            leverage: worst.leverage,
            status: 'PENDING',
            closeOnly: true,
            reduceOnly: true,
          });
          try {
            await _submit(closingOrder);
            closedPositionIds.push(worst._id);
          } catch (e) {
            await Position.updateOne(
              { _id: worst._id, status: POSITION_STATUS.CLOSING, settled: { $ne: true } },
              { $set: { status: POSITION_STATUS.OPEN } }
            );
            console.error('[Worker] Stop-out close failed:', e.message);
            break; // engine breakage — defer to next tick rather than spin
          }

          // Re-evaluate margin level after the liquidation.
          curMetrics = await riskService.calculateAccountMetrics(account.userId, accId, account.baseCurrency);
          curLvl = Number(curMetrics.marginLevel);
          // If usedMargin is now 0 we're done regardless of margin level math.
          if (!gt(curMetrics.usedMargin, '0')) break;
        }

        if (closedPositionIds.length) {
          await MarginCall.create({
            userId: account.userId,
            accountId: accId,
            type: 'STOP_OUT',
            marginLevel: curMetrics.marginLevel,
            equity: curMetrics.equity,
            usedMargin: curMetrics.usedMargin,
            actionTaken: 'POSITION_LIQUIDATED',
            closedPositionIds,
          });
          notifyUser(String(account.userId), 'notifications', {
            type: 'STOP_OUT',
            accountId: String(accId),
            liquidatedCount: closedPositionIds.length,
            marginLevel: curMetrics.marginLevel,
          });
        }
      }
    }
  }
};

/**
 * Close EVERY open position on an account, in one pass.
 *
 * Used whenever floating equity has reached zero — from either the stop-out
 * sweep or negative-balance protection. It is deliberately all-or-nothing: a
 * partial liquidation can leave a winning leg open on an account that is
 * already wiped out, and realising that leg afterwards pays the user out of an
 * account with nothing in it.
 *
 * Every close is booked at `metrics.marks` — the same prices the equity
 * calculation used — so the settled result matches the figure that triggered
 * the liquidation instead of wherever the market drifted to meanwhile.
 *
 * @returns {Promise<Array>} ids of the positions actually claimed and submitted
 */
const liquidateAll = async (account, accId, metrics, reason) => {
  const positions = await Position.find({ accountId: accId, status: POSITION_STATUS.OPEN });
  const closedIds = [];

  for (const p of positions) {
    // Atomic OPEN → CLOSING claim: if a manual close or SL/TP got here first,
    // leave it alone rather than submitting a second closing order.
    const claimed = await Position.findOneAndUpdate(
      { _id: p._id, status: POSITION_STATUS.OPEN, settled: { $ne: true } },
      { $set: { status: POSITION_STATUS.CLOSING, closeReason: reason } },
      { new: true }
    );
    if (!claimed) continue;

    // routing + executionSource stamped by orderRouter inside _submit().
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
      status: 'PENDING',
      closeOnly: true,
      forcedFillPrice: metrics.marks?.[String(p._id)] || null,
    });
    try {
      await _submit(closingOrder);
      closedIds.push(p._id);
    } catch (e) {
      await Position.updateOne(
        { _id: p._id, status: POSITION_STATUS.CLOSING, settled: { $ne: true } },
        { $set: { status: POSITION_STATUS.OPEN } }
      );
      console.error(`[Worker] ${reason} close failed for ${p._id}:`, e.message);
    }
  }
  return closedIds;
};

/**
 * STOP-OUT: the whole account, in one pass, in the right order.
 *
 * Equity has reached zero, so the account is finished. Three things have to
 * happen together, and the order is not arbitrary:
 *
 *   1. cancel live orders  — before closing, so a resting limit can't fill
 *                            into the gap and re-open exposure mid-liquidation;
 *   2. close all positions — every leg, winners included. Closing only losers
 *                            leaves a winning leg to be realised later out of
 *                            an account with nothing behind it;
 *   3. settle to exactly 0 — deficit absorbed AND residual credit cleared,
 *                            but only once every fill has landed.
 *
 * Idempotent throughout: order cancellation and position claims are both
 * status-guarded, so a second pass (a re-trigger, a concurrent sweep) finds
 * nothing left to do rather than doing it twice.
 */
const stopOutAccount = async (account, accId, metrics) => {
  // THE LATCH — and the reason this is race-safe.
  //
  // Flipping status to STOPPED_OUT is a single conditional write: it only
  // succeeds while the account is NOT already stopped out. That gives two
  // guarantees at once.
  //
  //   Against the user: the latch lands BEFORE a single position is touched,
  //   and orderRouter rejects on it, so an order sent in the same instant as
  //   the stop-out cannot open exposure into an account being wound down.
  //   There is no window where positions are closing but orders still pass.
  //
  //   Against ourselves: two sweeps (fast + main tick) hitting the same account
  //   race on this write, and exactly one wins. The loser returns immediately
  //   rather than running a second liquidation over the same positions. That is
  //   what makes repeated price updates trigger stop-out exactly once.
  const latched = await TradingAccount.findOneAndUpdate(
    { _id: accId, status: { $ne: 'STOPPED_OUT' } },
    { $set: { status: 'STOPPED_OUT', stoppedOutAt: new Date() } },
    { new: true }
  );
  if (!latched) return []; // another pass owns this liquidation

  await cancelLiveOrders(accId, 'STOP_OUT');
  const closed = await liquidateAll(account, accId, metrics, 'STOP_OUT');
  await settleWipeoutToZero(account, accId);
  return closed;
};

/**
 * Cancel every order on an account that could still execute, releasing the
 * margin locked against the unfilled part.
 *
 * A resting limit order survives a liquidation otherwise: the account is wiped
 * out, every position is closed, and then that order fills and opens fresh
 * exposure on an account with nothing behind it. Status-guarded, so a fill that
 * wins the race is left alone and a second stop-out finds nothing to do.
 */
const cancelLiveOrders = async (accId, reason) => {
  const LIVE = [ORDER_STATUS.PENDING, ORDER_STATUS.PARTIALLY_FILLED];
  // Broker orders carry accountId for ownership/grouping only (their wallet is
  // never touched), so they match this query too. Cancelling one here would mark
  // it CANCELLED platform-side while it stayed live at the broker — our record
  // and the user's real order book would then disagree about an executable
  // order. An internal stop-out does not entitle us to pull orders out of
  // somebody else's brokerage account. See INTERNAL_ONLY.
  const orders = await Order.find({ ...INTERNAL_ONLY, accountId: accId, status: { $in: LIVE } });
  const { releaseUnfilledMargin } = require('./orderMargin.service');
  const cancelled = [];

  for (const order of orders) {
    // INTERNAL_ONLY sits on the WRITE as well as the read that fed this loop.
    // The loop awaits a wallet release per order, so that snapshot is stale by
    // the time most of these claims run, and this is the single statement that
    // could otherwise stamp CANCELLED on a live broker order — marking it dead
    // here while it stays executable in the user's own brokerage account.
    const claimed = await Order.findOneAndUpdate(
      { _id: order._id, ...INTERNAL_ONLY, status: { $in: LIVE } },
      { $set: { status: ORDER_STATUS.CANCELLED, cancellationReason: reason } },
      { new: true }
    );
    if (!claimed) continue;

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
    await releaseUnfilledMargin(claimed, reason);
    cancelled.push(order._id);
  }
  return cancelled;
};

/**
 * Settle a wiped-out account to EXACTLY zero — balance AND locked.
 *
 * floorNegativeBalances only lifts deficits. This also removes a residual
 * CREDIT, because a liquidation can leave one: closes fill a moment apart, and
 * a hedged book whose winning leg settles last can land the account above zero.
 * An account declared finished must not then be worth something — that residue
 * is a payout from a book with nothing behind it.
 *
 * Runs only once the account is genuinely FLAT. A position still OPEN or
 * CLOSING means a fill is outstanding, and zeroing the wallet before it lands
 * would either erase money about to arrive or bank a number about to change.
 *
 * @returns {Promise<boolean>} true if the account was flat and settled
 */
const settleWipeoutToZero = async (account, accId) => {
  const stillOpen = await Position.countDocuments({
    accountId: accId,
    status: { $in: [POSITION_STATUS.OPEN, POSITION_STATUS.CLOSING] },
  });
  if (stillOpen) return false; // a fill is still in flight — retry next tick

  const { Wallet, WalletLedger } = require('../models/Wallet');
  const wallets = await Wallet.find({ accountId: accId }).lean();

  for (const w of wallets) {
    const before = Number(w.balance);
    if (!Number.isFinite(before) || before === 0) continue;

    // Optimistic lock on the exact string we read: if a settle landed between
    // the read and this write, skip rather than clobber the newer number.
    const updated = await Wallet.findOneAndUpdate(
      { _id: w._id, balance: w.balance },
      { $set: { balance: '0' } },
      { new: false }
    );
    if (!updated) continue;

    try {
      await WalletLedger.create({
        walletId: w._id,
        userId: account.userId,
        accountId: accId,
        type: 'ADJUSTMENT',
        currency: w.currency,
        amount: (before < 0 ? '+' : '') + (-before).toFixed(2),
        balanceAfter: '0',
        referenceType: 'STOP_OUT_SETTLEMENT',
        note: before < 0
          ? `Broker absorbed ${Math.abs(before).toFixed(2)} ${w.currency} (account wiped out)`
          : `Residual ${before.toFixed(2)} ${w.currency} cleared on wipe-out settlement`,
      });
    } catch (lErr) {
      console.warn('[Worker] wipe-out ledger insert failed:', lErr.message);
    }
    console.log(`[Worker] Wipe-out settled: account ${account.accountNumber} ${before.toFixed(2)} → 0.00 ${w.currency}`);
  }

  // ── Then the OTHER number a wipe-out leaves behind: `locked`. ──
  //
  // Margin is released per position and per order, each one a separate
  // write. A liquidation runs dozens of them at once, and any that rounds
  // short or fails outright leaves a few cents reserved against something
  // that no longer exists. Nothing swept it up: the balance was settled to
  // zero and `locked` was never touched, so the next deposit landed on a
  // wallet that still held the residue — credit 1000.00 and free shows
  // 999.89, with nothing in Pending to explain the missing eleven cents.
  // Until now the remedy was an admin running
  // `scripts/audit-locked-margin.js --fix` by hand.
  //
  // Safe here and ONLY here: positions were checked above, the orders were
  // cancelled before this ran, and both are re-checked against the database
  // rather than against what this pass believes it did.
  const stillLive = await Order.countDocuments({
    ...INTERNAL_ONLY,
    accountId: accId,
    status: { $in: [ORDER_STATUS.PENDING, ORDER_STATUS.PARTIALLY_FILLED] },
  });
  if (stillLive) return true; // an order still holds margin legitimately

  const stillHolding = await Position.countDocuments({
    accountId: accId,
    status: { $in: [POSITION_STATUS.OPEN, POSITION_STATUS.CLOSING] },
  });
  if (stillHolding) return true; // re-opened underneath us; leave it alone

  for (const w of wallets) {
    // The guard is re-asserted INSIDE the write, as `$expr` on the stored
    // string: a release landing between the read and this update must not
    // be clobbered, and a wallet already at zero must not be written at all
    // (it would log a release of nothing).
    const unlocked = await Wallet.findOneAndUpdate(
      { _id: w._id, $expr: { $gt: [{ $toDouble: { $ifNull: ['$locked', '0'] } }, 0] } },
      { $set: { locked: '0' } },
      { new: false }, // pre-update doc, so we can say what was released
    );
    if (!unlocked) continue;

    const freed = Number(unlocked.locked) || 0;

    // An AuditLog row, not a WalletLedger one: no money moved. The balance
    // is unchanged and only its AVAILABILITY changed, so a ledger entry
    // with an amount would misreport a transfer that never happened.
    try {
      const { AuditLog } = require('../models/index');
      await AuditLog.create({
        actorId: account.userId,
        actorRole: 'SYSTEM',
        action: 'STOP_OUT_LOCKED_MARGIN_RELEASED',
        targetType: 'WALLET',
        targetId: String(w._id),
        metadata: {
          accountId: String(accId),
          accountNumber: account.accountNumber,
          currency: w.currency,
          releasedLocked: freed.toFixed(2),
          reason: 'STOP_OUT',
        },
      });
    } catch (aErr) {
      console.warn('[Worker] locked-release audit insert failed:', aErr.message);
    }

    console.log(
      `[Worker] Wipe-out released orphaned margin: account ${account.accountNumber} ` +
      `${freed.toFixed(2)} ${w.currency} unlocked`,
    );
  }

  return true;
};

/**
 * Floor wallet balances that have gone negative, and record who absorbed it.
 *
 * This is its own sweep, not just a step inside checkNegativeBalanceProtection.
 * That function iterates accounts holding OPEN positions — so the moment the
 * LAST position closes, the account drops off the list. A deficit created by
 * that final close (a manual close, an SL, a stop-out fill worse than equity)
 * was therefore never floored, and the balance sat negative indefinitely: the
 * exact state a user sees as "I closed it myself and my balance is below zero".
 * A wallet in deficit does not need an open position to qualify for
 * protection — it only needs to be in deficit.
 *
 * @param {string|object} [accountId] limit to one account; omit to sweep all.
 */
const floorNegativeBalances = async (accountId) => {
  const { Wallet, WalletLedger } = require('../models/Wallet');
  const isNegative = { $expr: { $lt: [{ $toDouble: '$balance' }, 0] } };
  const wallets = await Wallet.find(accountId ? { accountId, ...isNegative } : isNegative).lean();

  for (const w of wallets) {
    const account = await TradingAccount.findById(w.accountId);
    if (!account || !account.negativeBalanceProtection) continue;

    // Re-assert the precondition inside the atomic update: a settle landing on
    // the other side between the read and the write must not let the broker
    // absorb a deficit twice.
    const floored = await Wallet.findOneAndUpdate(
      { _id: w._id, ...isNegative },
      [{ $set: { balance: '0' } }],
      { new: false } // pre-update doc, so we can log what was absorbed
    );
    if (!floored) continue;

    const absorbed = Math.abs(Number(floored.balance)).toFixed(2);
    try {
      await WalletLedger.create({
        walletId: floored._id,
        userId: account.userId,
        accountId: w.accountId,
        type: 'ADJUSTMENT',
        currency: floored.currency,
        amount: '+' + absorbed,
        balanceAfter: '0',
        referenceType: 'NEGATIVE_BALANCE_PROTECTION',
        note: `Broker absorbed ${absorbed} ${floored.currency} (negative balance protection)`,
      });
    } catch (lErr) {
      console.warn('[Worker] negative-balance ledger insert failed:', lErr.message);
    }
    console.log(`[Worker] Negative balance protection: zeroed account ${account.accountNumber}, broker absorbed ${absorbed}`);
    notifyUser(String(account.userId), 'notifications', {
      type: 'NEGATIVE_BALANCE_PROTECTION',
      accountId: String(w.accountId),
      message: `Balance reset to zero; ${absorbed} ${floored.currency} absorbed.`,
    });
  }
};

/**
 * Negative balance protection (doc §7.10).
 * When equity (balance + unrealized PnL) <= 0:
 *   1. Close all open positions on the account at last price
 *   2. Floor the wallet balance at 0 (broker absorbs the loss)
 *   3. Log event as MarginCall with type=NEGATIVE_BALANCE
 * Only runs for accounts where TradingAccount.negativeBalanceProtection === true.
 */
const checkNegativeBalanceProtection = async () => {
  const accountIds = await Position.distinct('accountId', { status: POSITION_STATUS.OPEN });
  for (const accId of accountIds) {
    const account = await TradingAccount.findById(accId);
    if (!account || !account.negativeBalanceProtection) continue;

    const metrics = await riskService.calculateAccountMetrics(account.userId, accId, account.baseCurrency);
    if (lte(metrics.equity, '0')) {
      // Same event, same handling as the stop-out path: equity <= 0 means the
      // account is finished, whichever sweep noticed first. One implementation
      // so the two can never drift into behaving differently.
      const closedIds = await stopOutAccount(account, accId, metrics);

      await MarginCall.create({
        userId: account.userId,
        accountId: accId,
        type: 'NEGATIVE_BALANCE',
        marginLevel: metrics.marginLevel,
        equity: metrics.equity,
        usedMargin: metrics.usedMargin,
        actionTaken: 'BALANCE_RESET',
        closedPositionIds: closedIds,
      });
      notifyUser(String(account.userId), 'notifications', {
        type: 'NEGATIVE_BALANCE_PROTECTION',
        accountId: String(accId),
        message: 'All positions closed; account balance reset to zero.',
      });
    }
  }
};

/**
 * Auto mode-switching for instruments (doc §4.4).
 * Per-instrument autoSwitchRules:
 *   - internalWhenMarketClosed: switch to INTERNAL when outside tradingHours
 *   - internalVolumeThreshold: switch to INTERNAL when 24h internal volume crosses threshold
 *   - externalVolatilityThresholdPct: switch to EXTERNAL when 5min price change exceeds %
 *
 * Decisions are mutually exclusive (volatility wins over volume wins over hours).
 * Only flips the mode if it would actually change to avoid noisy DB writes.
 */
const checkAutoModeSwitch = async () => {
  const instruments = await Instrument.find({
    isActive: true,
    'autoSwitchRules.enabled': true,
  });
  if (!instruments.length) return;

  const now = new Date();
  for (const inst of instruments) {
    let targetMode = inst.mode;
    let reason = null;

    // Rule 1 (highest priority): volatility-based switch to EXTERNAL
    if (inst.autoSwitchRules.externalVolatilityThresholdPct != null) {
      const fiveMinAgo = new Date(now.getTime() - 5 * 60 * 1000);
      const recent = await Trade.find({ symbol: inst.symbol, executedAt: { $gte: fiveMinAgo } })
        .sort({ executedAt: 1 })
        .lean();
      if (recent.length >= 2) {
        const first = Number(recent[0].price);
        const last = Number(recent[recent.length - 1].price);
        if (first > 0) {
          const pctChange = Math.abs(((last - first) / first) * 100);
          if (pctChange >= inst.autoSwitchRules.externalVolatilityThresholdPct) {
            targetMode = 'EXTERNAL';
            reason = `volatility ${pctChange.toFixed(2)}% >= threshold`;
          }
        }
      }
    }

    // Rule 2: liquidity-based graduation Hybrid -> Internal
    if (!reason && inst.autoSwitchRules.internalVolumeThreshold) {
      const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);
      const trades = await Trade.find({ symbol: inst.symbol, routing: 'INTERNAL', executedAt: { $gte: dayAgo } }).lean();
      let totalVolume = 0;
      for (const t of trades) totalVolume += Number(t.quantity);
      if (totalVolume >= Number(inst.autoSwitchRules.internalVolumeThreshold)) {
        targetMode = 'INTERNAL';
        reason = `24h internal volume ${totalVolume.toFixed(2)} >= threshold`;
      }
    }

    // Rule 3: market-hours fallback (lowest priority)
    if (!reason && inst.autoSwitchRules.internalWhenMarketClosed && inst.tradingHours) {
      const day = now.getUTCDay();
      const utcHm = `${String(now.getUTCHours()).padStart(2, '0')}:${String(now.getUTCMinutes()).padStart(2, '0')}`;
      const inDay = !inst.tradingHours.days || inst.tradingHours.days.includes(day);
      const start = inst.tradingHours.start;
      const end = inst.tradingHours.end;
      // Handle windows that wrap midnight (e.g. start='22:00', end='06:00')
      const inWindow = start <= end
        ? utcHm >= start && utcHm <= end
        : utcHm >= start || utcHm <= end;
      const marketOpen = inDay && inWindow;
      if (!marketOpen) {
        targetMode = 'INTERNAL';
        reason = 'external market closed';
      }
    }

    // Apply if changed
    if (targetMode !== inst.mode) {
      console.log(`[Worker] Auto mode-switch ${inst.symbol}: ${inst.mode} -> ${targetMode} (${reason})`);
      inst.mode = targetMode;
      // Safety: if switching to INTERNAL, force-disable B-book
      if (targetMode === 'INTERNAL' && inst.bBookEnabled) {
        inst.bBookEnabled = false;
      }
      await inst.save();
    }
  }
};

/**
 * OCO sibling cancellation (doc Phase 8).
 * For every order group: if any leg is FILLED, cancel all sibling legs that are still PENDING.
 * If any leg is CANCELLED by user/admin, also cancel siblings (so the group always exits cleanly).
 */
const processOcoGroups = async () => {
  const PriceAlert = require('../models/PriceAlert'); // (loaded once for this tick block)
  // Find recently completed orders that have an ocoGroupId.
  //
  // Broker orders never join an OCO group today, and must not start silently:
  // the cancel below goes through orderRouter, which has no idea the sibling
  // lives at a broker. Excluded on both sides so an OCO-capable broker path has
  // to opt in deliberately instead of inheriting an unsafe cancel.
  // See INTERNAL_ONLY.
  const completedSinceLast = await Order.find({
    ...INTERNAL_ONLY,
    ocoGroupId: { $ne: null },
    status: { $in: [ORDER_STATUS.FILLED, ORDER_STATUS.CANCELLED, ORDER_STATUS.REJECTED] },
    updatedAt: { $gte: new Date(Date.now() - 30 * 1000) }, // last 30s
  }).select('ocoGroupId _id').lean();

  const groups = new Set(completedSinceLast.map((o) => `${o.ocoGroupId}|${o._id}`));
  const seenGroups = new Set();

  for (const key of groups) {
    const [ocoGroupId, completedId] = key.split('|');
    if (seenGroups.has(ocoGroupId)) continue;
    seenGroups.add(ocoGroupId);

    const siblings = await Order.find({
      ...INTERNAL_ONLY, // never aim an internal cancel at a broker-side order
      ocoGroupId,
      _id: { $ne: completedId },
      status: ORDER_STATUS.PENDING,
    });
    for (const sib of siblings) {
      try {
        // Route the cancel so an A-book sibling is also cancelled on the LP.
        await orderRouter.routeCancel({ order: sib });
        notifyUser(String(sib.userId), 'orders', {
          event: 'OCO_CANCELLED',
          orderId: String(sib._id),
          symbol: sib.symbol,
        });
      } catch (e) {
        console.error('[Worker] OCO sibling cancel failed:', e.message);
      }
    }
  }
};

/**
 * Trailing stop loss update.
 * For each open position with trailingDistance:
 *   1. Update high-watermark when price moves favorably
 *   2. Compute effective SL = watermark ± distance
 *   3. If price has retraced past effective SL, close position
 */
const updateTrailingStops = async () => {
  const positions = await Position.find({
    status: POSITION_STATUS.OPEN,
    trailingDistance: { $ne: null },
  });
  const { sideQuotes } = require('../utils/quotes');
  for (const pos of positions) {
    const inst = await Instrument.findById(pos.instrumentId).lean();
    if (!inst || !inst.lastPrice) continue;
    // A trailing stop is a stop loss: judged, like checkSlTp, on the server's
    // bid for a BUY position and its ask for a SELL.
    const quote = sideQuotes(inst);
    if (!quote) continue;
    const price = pos.side === 'BUY' ? quote.bid : quote.ask;

    // Update watermark and check exit
    let watermark = pos.trailingHighWatermark || pos.entryPrice;
    let effectiveSl;
    let triggered = false;
    if (pos.side === 'BUY') {
      // For longs: watermark is highest seen price; SL trails behind
      if (gt(price, watermark)) watermark = price;
      effectiveSl = sub(watermark, pos.trailingDistance);
      if (lte(price, effectiveSl)) triggered = true;
    } else {
      if (lt(price, watermark)) watermark = price;
      effectiveSl = add(watermark, pos.trailingDistance);
      if (gte(price, effectiveSl)) triggered = true;
    }

    // Only persist the watermark when it actually moved — pre-fix every
    // tick wrote N positions to the DB regardless of whether anything
    // changed (5s × N positions = a lot of useless write traffic).
    const prevWatermark = pos.trailingHighWatermark;
    if (String(prevWatermark) !== String(watermark)) {
      pos.trailingHighWatermark = watermark;
      await pos.save();
    }

    if (triggered) {
      // Atomic claim — same idempotency contract as manual close + SL/TP.
      const claimed = await Position.findOneAndUpdate(
        { _id: pos._id, status: POSITION_STATUS.OPEN, settled: { $ne: true } },
        { $set: { status: POSITION_STATUS.CLOSING, closeReason: 'TRAILING_STOP' } },
        { new: true }
      );
      if (!claimed) continue;

      // routing + executionSource stamped by orderRouter inside _submit().
      // Hedge mode: positionSide echoes the source so the close targets
      // the right bucket (LONG/SHORT) and doesn't accidentally hit the
      // user's opposite-side position on the same symbol.
      const oppositeSide = pos.side === 'BUY' ? 'SELL' : 'BUY';
      const sourcePositionSide = pos.positionSide || (pos.side === 'BUY' ? 'LONG' : 'SHORT');
      const closingOrder = await Order.create({
        userId: pos.userId,
        accountId: pos.accountId,
        instrumentId: pos.instrumentId,
        symbol: pos.symbol,
        side: oppositeSide,
        positionSide: sourcePositionSide,
        // Fills on the bid / ask the stop was judged at (see checkSlTp).
        forcedFillPrice: String(inst.lastPrice),
        type: 'MARKET',
        quantity: pos.quantity,
        leverage: pos.leverage,
        status: 'PENDING',
        closeOnly: true,
        reduceOnly: true,
      });
      try {
        await _submit(closingOrder);
        notifyUser(String(pos.userId), 'positions', {
          event: 'TRAILING_STOP_HIT',
          positionId: String(pos._id),
          symbol: pos.symbol,
          price,
        });
      } catch (e) {
        // Release claim so next tick can retry.
        await Position.updateOne(
          { _id: pos._id, status: POSITION_STATUS.CLOSING, settled: { $ne: true } },
          { $set: { status: POSITION_STATUS.OPEN } }
        );
        console.error('[Worker] Trailing stop close failed:', e.message);
      }
    }
  }
};

/**
 * Alerts (doc §7.14) — price, volume and indicator conditions, TradingView
 * style. All of it lives in services/alertEngine; this step only runs it.
 */
const checkPriceAlerts = async () => {
  await require('./alertEngine').runAlerts();
};

/**
 * Futures/options EXPIRY square-off. Any OPEN position whose instrument has
 * passed its expiryDate is force-closed (cash-settled at the last price for
 * B-book). Uses the same atomic OPEN→CLOSING claim + closeOnly route as SL/TP,
 * so the normal engine + wallet settlement runs. The closeOnly order goes via
 * orderRouter (not the HTTP controller), so the market-closed gate doesn't
 * block settlement at expiry time.
 */
const checkExpiry = async () => {
  const expired = await Instrument.find({
    segment: { $in: ['FUT', 'OPT'] },
    expiryDate: { $ne: null, $lte: new Date() },
  }).select('symbol segment optionType strike underlying').lean();
  if (!expired.length) return;

  // Options settle at INTRINSIC value, not the last traded premium. Stamp the
  // intrinsic price (from the underlying spot) as lastPrice so the B-book
  // square-off below fills there. CE = max(spot−K,0), PE = max(K−spot,0).
  for (const inst of expired) {
    if (inst.segment !== 'OPT' || !inst.optionType || inst.strike == null || !inst.underlying) continue;
    const spotDoc = await Instrument.findOne({ symbol: inst.underlying }).select('lastPrice').lean();
    const spot = spotDoc ? Number(spotDoc.lastPrice) : NaN;
    if (!Number.isFinite(spot)) continue; // no spot → fall back to last premium
    const K = Number(inst.strike);
    const intrinsic = inst.optionType === 'CE' ? Math.max(spot - K, 0) : Math.max(K - spot, 0);
    await Instrument.updateOne({ symbol: inst.symbol }, { $set: { lastPrice: String(intrinsic) } });
  }

  const symbols = expired.map((i) => i.symbol);
  const positions = await Position.find({
    symbol: { $in: symbols }, status: POSITION_STATUS.OPEN, settled: { $ne: true },
  });
  for (const pos of positions) {
    const claimed = await Position.findOneAndUpdate(
      { _id: pos._id, status: POSITION_STATUS.OPEN, settled: { $ne: true } },
      { $set: { status: POSITION_STATUS.CLOSING, closeReason: 'EXPIRY' } },
      { new: true }
    );
    if (!claimed) continue;
    const oppositeSide = pos.side === 'BUY' ? 'SELL' : 'BUY';
    const sourcePositionSide = pos.positionSide || (pos.side === 'BUY' ? 'LONG' : 'SHORT');
    const closingOrder = await Order.create({
      userId: pos.userId, accountId: pos.accountId, instrumentId: pos.instrumentId,
      symbol: pos.symbol, side: oppositeSide, positionSide: sourcePositionSide,
      type: ORDER_TYPE.MARKET, quantity: pos.quantity, leverage: pos.leverage,
      status: ORDER_STATUS.PENDING, closeOnly: true, reduceOnly: true,
    });
    try {
      await _submit(closingOrder);
      notifyUser(String(pos.userId), 'positions', { event: 'EXPIRY', positionId: String(pos._id), symbol: pos.symbol });
    } catch (e) {
      await Position.updateOne(
        { _id: pos._id, status: POSITION_STATUS.CLOSING, settled: { $ne: true } },
        { $set: { status: POSITION_STATUS.OPEN } }
      );
      console.error('[Worker] expiry square-off failed:', e.message);
    }
  }

  // ── Deactivate the expired contracts themselves so they drop out of the
  //    tradeable lists (those filter on isActive, NOT expiryDate — a past-
  //    expiry future would otherwise linger as tradeable). We DON'T delete:
  //    the record + price history stays for audit / closed-position lookups.
  //    Options are also deactivated by the daily Dhan sync; doing it here too
  //    means it happens the moment expiry passes, not only on the next sync.
  //    Idempotent — the isActive:true guard skips ones already hidden, and the
  //    square-off query above is un-gated on isActive so a failed/retried close
  //    still gets picked up next tick.
  try {
    const deact = await Instrument.updateMany(
      { segment: { $in: ['FUT', 'OPT'] }, expiryDate: { $ne: null, $lte: new Date() }, isActive: true },
      { $set: { isActive: false } },
    );
    if (deact.modifiedCount) console.log(`[Worker] expiry: deactivated ${deact.modifiedCount} expired contract(s)`);
  } catch (e) {
    console.error('[Worker] expiry deactivation failed:', e.message);
  }
};

/**
 * Intraday (MIS) auto square-off. Any OPEN equity position opened with
 * productType:'INTRADAY' is force-closed at/after 15:15 IST on a trading day —
 * same atomic OPEN→CLOSING claim + closeOnly route as expiry/SL-TP, so wallet
 * settlement (incl. intraday STT) runs normally. closeOnly via orderRouter, so
 * the market-closed gate doesn't block it. Tunable: INTRADAY_SQUAREOFF_IST (min).
 */
const SQUAREOFF_IST_MIN = Number(process.env.INTRADAY_SQUAREOFF_IST) || (15 * 60 + 15); // 15:15 IST

const checkIntradaySquareOff = async () => {
  const ist = new Date(Date.now() + 5.5 * 60 * 60 * 1000); // shift to IST (read via getUTC*)
  const istMin = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  const istDay = ist.getUTCDay();
  if (istDay === 0 || istDay === 6) return;   // weekend — nothing to square off
  if (istMin < SQUAREOFF_IST_MIN) return;     // before the square-off time

  const positions = await Position.find({
    productType: 'INTRADAY', status: POSITION_STATUS.OPEN, settled: { $ne: true },
  });
  for (const pos of positions) {
    const claimed = await Position.findOneAndUpdate(
      { _id: pos._id, status: POSITION_STATUS.OPEN, settled: { $ne: true } },
      { $set: { status: POSITION_STATUS.CLOSING, closeReason: 'INTRADAY_SQUAREOFF' } },
      { new: true }
    );
    if (!claimed) continue;
    const oppositeSide = pos.side === 'BUY' ? 'SELL' : 'BUY';
    const sourcePositionSide = pos.positionSide || (pos.side === 'BUY' ? 'LONG' : 'SHORT');
    const closingOrder = await Order.create({
      userId: pos.userId, accountId: pos.accountId, instrumentId: pos.instrumentId,
      symbol: pos.symbol, side: oppositeSide, positionSide: sourcePositionSide,
      type: ORDER_TYPE.MARKET, quantity: pos.quantity, leverage: pos.leverage,
      status: ORDER_STATUS.PENDING, closeOnly: true, reduceOnly: true,
    });
    try {
      await _submit(closingOrder);
      notifyUser(String(pos.userId), 'positions', { event: 'INTRADAY_SQUAREOFF', positionId: String(pos._id), symbol: pos.symbol });
    } catch (e) {
      await Position.updateOne(
        { _id: pos._id, status: POSITION_STATUS.CLOSING, settled: { $ne: true } },
        { $set: { status: POSITION_STATUS.OPEN } }
      );
      console.error('[Worker] intraday square-off failed:', e.message);
    }
  }
};

/**
 * Brokers whose Trading Rules pass `pick`, each with its rules. The platform
 * (DEFAULT) reads SystemSetting; each white-label broker its own TenantSetting.
 * @returns {Promise<Array<{ tenantId: any, isDefault: boolean, rules: object }>>}
 */
const _brokersWithRule = async (pick) => {
  const tradingRules = require('./tradingRules.service');
  const tenantService = require('./tenantService');
  const Tenant = require('../models/Tenant');
  const tenants = await Tenant.find({}).select('_id isDefault').lean();
  const def = await tenantService.defaultTenant().catch(() => null);
  const out = [];
  for (const t of tenants.length ? tenants : [{ _id: null, isDefault: true }]) {
    const rules = await tradingRules.getRules({ tenantId: t.isDefault ? (def ? def.id : null) : String(t._id) });
    if (pick(rules)) out.push({ tenantId: t._id, isDefault: !!t.isDefault, rules });
  }
  return out;
};

/** Limits a worker query to one broker's rows. Rows written before tenancy carry no tenantId — they are the platform's. */
const _brokerScope = (b) => (b.tenantId ? { tenantId: b.isDefault ? { $in: [b.tenantId, null] } : b.tenantId } : {});

/**
 * Square one position off at the market price under a house rule: the atomic
 * OPEN→CLOSING claim + closeOnly route the intraday square-off uses, so wallet
 * settlement runs normally. Tells the client live and in the bell.
 * @returns {Promise<boolean>} true when this call closed it
 */
const _squareOffForRule = async (pos, closeReason, { event, title, message }) => {
  const claimed = await Position.findOneAndUpdate(
    { _id: pos._id, status: POSITION_STATUS.OPEN, settled: { $ne: true } },
    { $set: { status: POSITION_STATUS.CLOSING, closeReason } },
    { new: true }
  ).setOptions({ tenant: false });
  if (!claimed) return false;
  const oppositeSide = pos.side === 'BUY' ? 'SELL' : 'BUY';
  const sourcePositionSide = pos.positionSide || (pos.side === 'BUY' ? 'LONG' : 'SHORT');
  const closingOrder = await Order.create({
    userId: pos.userId, accountId: pos.accountId, instrumentId: pos.instrumentId,
    symbol: pos.symbol, side: oppositeSide, positionSide: sourcePositionSide,
    type: ORDER_TYPE.MARKET, quantity: pos.quantity, leverage: pos.leverage,
    status: ORDER_STATUS.PENDING, closeOnly: true, reduceOnly: true,
  });
  try {
    await _submit(closingOrder);
  } catch (e) {
    await Position.updateOne(
      { _id: pos._id, status: POSITION_STATUS.CLOSING, settled: { $ne: true } },
      { $set: { status: POSITION_STATUS.OPEN, closeReason: null } }
    ).setOptions({ tenant: false });
    console.error(`[Worker] ${closeReason} square-off failed:`, e.message);
    return false;
  }
  notifyUser(String(pos.userId), 'positions', { ...event, positionId: String(pos._id), symbol: pos.symbol });
  try {
    await Notification.create({ userId: pos.userId, type: 'TRADE', title, message, channels: ['IN_APP'] });
  } catch (_) { /* the close stands even if the bell entry fails */ }
  return true;
};

/**
 * Maximum holding period (Trading Rules → maxHoldingDays). A position open
 * longer than its broker allows is squared off at the market price — the same
 * OPEN→CLOSING claim + closeOnly route as the intraday square-off, so wallet
 * settlement runs normally. Close reason MAX_HOLDING_PERIOD. Runs at most once
 * a minute; brokers with the rule off (0, the default) are never scanned.
 */
let _lastHoldingSweep = 0;
const checkMaxHolding = async ({ now = Date.now(), force = false } = {}) => {
  if (!force && now - _lastHoldingSweep < 60_000) return { closed: 0 };
  _lastHoldingSweep = now;

  const brokers = await _brokersWithRule((rules) => rules.maxHoldingDays > 0);
  if (!brokers.length) return { closed: 0 };

  let closed = 0;
  for (const b of brokers) {
    const days = b.rules.maxHoldingDays;
    const cutoff = new Date(now - days * 24 * 60 * 60 * 1000);
    const filter = { ..._brokerScope(b), status: POSITION_STATUS.OPEN, settled: { $ne: true }, openedAt: { $lte: cutoff } };
    const positions = await Position.find(filter).setOptions({ tenant: false }).limit(200);
    for (const pos of positions) {
      const ok = await _squareOffForRule(pos, 'MAX_HOLDING_PERIOD', {
        event: { event: 'MAX_HOLDING_PERIOD', days },
        title: `${pos.symbol} squared off`,
        message: `Your ${pos.symbol} position was held longer than ${days} days, the maximum allowed, and was squared off at the market price.`,
      });
      if (ok) closed += 1;
    }
  }
  return { closed };
};

/**
 * Square-off before a corporate action's ex-date (Trading Rules →
 * corporateActionSquareOff; the broker's terms: "all open positions in the
 * affected script may be squared off before the Ex-Date at the prevailing
 * Bid/Ask price").
 *
 * For each not-yet-applied action whose window [squareOffAt, exDate) is open,
 * and each broker with the rule on: resting orders that would open a position
 * in the symbol are cancelled first (so none fills between the closes), then
 * every open position there is squared off at the market price, close reason
 * CORPORATE_ACTION. New positions are refused at placement meanwhile
 * (tradingRules.assertNoCorporateActionSquareOff), so after the first sweep
 * there is normally nothing left; later sweeps catch a fill that raced it.
 * Runs at most once a minute. Internal orders and positions only — a broker's
 * record is never touched (INTERNAL_ONLY).
 */
let _lastCorpSquareOffSweep = 0;
const checkCorporateActionSquareOff = async ({ now = Date.now(), force = false } = {}) => {
  const none = { closed: 0, cancelled: 0 };
  if (!force && now - _lastCorpSquareOffSweep < 60_000) return none;
  _lastCorpSquareOffSweep = now;

  const CorporateAction = require('../models/CorporateAction');
  const at = new Date(now);
  const due = await CorporateAction.find({
    applied: false,
    squareOffAt: { $ne: null, $lte: at },
    exDate: { $gt: at },
  }).sort({ exDate: 1 }).limit(50).lean();
  if (!due.length) return none;

  const brokers = await _brokersWithRule((rules) => rules.corporateActionSquareOff === 1);
  if (!brokers.length) return none;

  const corp = require('./corporateActions.service');
  const { releaseUnfilledMargin } = require('./orderMargin.service');
  const LIVE = [ORDER_STATUS.PENDING, ORDER_STATUS.PARTIALLY_FILLED];
  let closed = 0;
  let cancelled = 0;

  for (const ca of due) {
    const what = `${corp.typeLabel(ca.type)} (ex-date ${corp.exDateLabel(ca.exDate)})`;
    let closedHere = 0;
    for (const b of brokers) {
      const scope = _brokerScope(b);

      const orders = await Order.find({
        ...INTERNAL_ONLY, ...scope, symbol: ca.symbol, status: { $in: LIVE },
        closeOnly: { $ne: true }, reduceOnly: { $ne: true },
      }).setOptions({ tenant: false }).limit(500);
      for (const o of orders) {
        // Claim first, status-guarded (as cancelLiveOrders does): an order that
        // filled since the read above is left alone — the engine's cancel does
        // not check status and would stamp CANCELLED over the fill.
        const claimed = await Order.findOneAndUpdate(
          { _id: o._id, ...INTERNAL_ONLY, status: { $in: LIVE } },
          { $set: { status: ORDER_STATUS.CANCELLED, cancellationReason: `Corporate action: ${what}` } },
          { new: true }
        ).setOptions({ tenant: false });
        if (!claimed) continue;
        try {
          // Out of the internal book (or off the LP), so it cannot match later.
          await orderRouter.routeCancel({ order: claimed });
        } catch (e) {
          console.error('[Worker] corporate-action order cancel (book/LP) failed:', e.message);
        }
        // Idempotent and latched; `claimed`, the document the claim returned.
        await releaseUnfilledMargin(claimed, 'Corporate action square-off');
        cancelled += 1;
        notifyUser(String(o.userId), 'orders', { event: 'CORPORATE_ACTION_CANCELLED', orderId: String(o._id), symbol: ca.symbol });
      }

      const positions = await Position.find({
        ...scope, symbol: ca.symbol, status: POSITION_STATUS.OPEN, settled: { $ne: true },
      }).setOptions({ tenant: false }).limit(500);
      for (const pos of positions) {
        const ok = await _squareOffForRule(pos, 'CORPORATE_ACTION', {
          event: { event: 'CORPORATE_ACTION', actionType: ca.type, exDate: ca.exDate },
          title: `${pos.symbol} squared off`,
          message: `Your ${pos.symbol} position was squared off at the market price ahead of the ${what}, as the trading terms provide.`,
        });
        if (ok) closedHere += 1;
      }
    }
    if (closedHere) {
      closed += closedHere;
      await CorporateAction.updateOne({ _id: ca._id, squaredOffAt: null }, { $set: { squaredOffAt: at } });
      await CorporateAction.updateOne({ _id: ca._id }, { $inc: { squaredOffCount: closedHere } });
      console.log(`[Worker] corporate action square-off: ${ca.type} ${ca.symbol} → ${closedHere} position(s)`);
    }
  }
  return { closed, cancelled };
};

/**
 * Apply due corporate actions (cash equity) once, on/after exDate.
 *   SPLIT/BONUS — adjust open positions (qty ×mult, entry ÷mult, SL/TP ÷mult,
 *     closedQty ×mult) + resting orders; notional/margin unchanged. Idempotent
 *     per position via `corpActionsApplied`.
 *   DIVIDEND — credit longs / debit shorts (amount × qty), idempotent via
 *     a DIVIDEND:<caId>:<posId> wallet dedupeKey.
 */
const applyCorporateActions = async () => {
  const CorporateAction = require('../models/CorporateAction');
  const pending = await CorporateAction.find({ applied: false, exDate: { $lte: new Date() } }).limit(50);
  if (!pending.length) return;
  const walletService = require('./walletService');

  for (const ca of pending) {
    const claimed = await CorporateAction.findOneAndUpdate(
      { _id: ca._id, applied: false },
      { $set: { applied: true, appliedAt: new Date() } },
      { new: true }
    );
    if (!claimed) continue;
    try {
      let affected = 0;
      const positions = await Position.find({ symbol: ca.symbol, status: POSITION_STATUS.OPEN, settled: { $ne: true } });

      if (ca.type === 'SPLIT' || ca.type === 'BONUS') {
        const mult = (Number(ca.ratioTo) || 1) / (Number(ca.ratioFrom) || 1);
        if (mult > 0 && mult !== 1) {
          const m = String(mult);
          for (const pos of positions) {
            const set = {
              quantity: mul(pos.quantity, m),
              entryPrice: div(pos.entryPrice, m),
              closedQuantity: mul(pos.closedQuantity || '0', m),
            };
            if (pos.stopLoss) set.stopLoss = div(pos.stopLoss, m);
            if (pos.takeProfit) set.takeProfit = div(pos.takeProfit, m);
            const res = await Position.updateOne(
              { _id: pos._id, corpActionsApplied: { $ne: ca._id } }, // idempotent
              { $set: set, $push: { corpActionsApplied: ca._id } }
            );
            affected += res.modifiedCount || 0;
          }
          // Resting LIMIT/STOP orders on the symbol: price ÷mult, qty ×mult.
          //
          // INTERNAL ones only. A broker order on the same Indian cash-equity
          // symbol — the exact overlap corporate actions live in — is a real
          // resting order at a real exchange. The exchange adjusts that order
          // itself; rewriting our copy only desyncs the record from the order,
          // and a Mongo write cannot amend price/qty at a broker anyway.
          // See INTERNAL_ONLY.
          const orders = await Order.find({ ...INTERNAL_ONLY, symbol: ca.symbol, status: { $in: [ORDER_STATUS.PENDING, ORDER_STATUS.PARTIALLY_FILLED] } });
          for (const o of orders) {
            const set = { quantity: mul(o.quantity, m) };
            if (o.price) set.price = div(o.price, m);
            if (o.stopPrice) set.stopPrice = div(o.stopPrice, m);
            await Order.updateOne({ _id: o._id }, { $set: set });
          }
        }
      } else if (ca.type === 'DIVIDEND') {
        const per = ca.amount || '0';
        for (const pos of positions) {
          const total = mul(pos.quantity, per);
          if (!gt(total, '0')) continue;
          const acct = await TradingAccount.findById(pos.accountId).select('baseCurrency').lean();
          const currency = (acct && acct.baseCurrency) || 'INR';
          const args = {
            userId: pos.userId, accountId: pos.accountId, currency, amount: total,
            type: 'DIVIDEND', referenceType: 'CORP_ACTION', referenceId: ca._id,
            note: `Dividend ${ca.symbol} @ ${per}/sh`, dedupeKey: `DIVIDEND:${ca._id}:${pos._id}`,
          };
          if (pos.side === 'BUY') await walletService.credit(args);  // long → credit
          else await walletService.debit(args);                     // short → debit
          notifyUser(String(pos.userId), 'wallet', { event: 'DIVIDEND', symbol: ca.symbol });
          affected++;
        }
      }

      await CorporateAction.updateOne({ _id: ca._id }, { $set: { appliedCount: affected } });
      console.log(`[Worker] corporate action: ${ca.type} ${ca.symbol} → ${affected} position(s)`);
    } catch (e) {
      console.error(`[Worker] corporate action ${ca._id} failed:`, e.message);
      await CorporateAction.updateOne({ _id: ca._id }, { $set: { applied: false, appliedAt: null } }); // retry next slow-tick
    }
  }
};

// Every sweep the tick performs, in order. Named so a failure can be attributed.
const TICK_STEPS = [
  ['stopOrders', () => triggerStopOrders()],
  ['limitOrders', () => triggerLimitOrders()],
  ['slTp', () => checkSlTp()],
  ['trailingStops', () => updateTrailingStops()],
  ['oco', () => processOcoGroups()],
  // ORDER MATTERS. Full liquidation runs FIRST.
  //
  // The partial stop-out closes the largest loser and stops as soon as the
  // margin level recovers. Running it first on a wiped-out account lets it
  // preempt the full liquidation: realising the loser lifts the margin level
  // just enough that equity no longer reads <= 0, so negativeBalance finds
  // nothing to do — and the winning leg survives, to be cashed out later from
  // an account that has nothing in it.
  ['negativeBalance', () => checkNegativeBalanceProtection()],
  ['marginStopOut', () => checkMarginAndStopOut()],
  // Runs after it, and independently: catches a deficit left behind once the
  // last position is already closed, which the above can no longer see.
  ['floorNegativeBalances', () => floorNegativeBalances()],
  ['priceAlerts', () => checkPriceAlerts()],
  ['autoModeSwitch', () => checkAutoModeSwitch()],
  ['expiry', () => checkExpiry()],
  ['intradaySquareOff', () => checkIntradaySquareOff()],
  ['maxHolding', () => checkMaxHolding()],
  ['corpActionSquareOff', () => checkCorporateActionSquareOff()],
  // Research signals: target / stop / expiry against live prices (every 10s).
  ['signals', () => require('./signal.service').trackSignals()],
];

/**
 * One pass over every sweep, every `intervalMs`.
 *
 * Each step is isolated. Previously all eleven ran as bare awaits inside a
 * SINGLE try/catch, so a throw in any earlier step — a bad instrument row in
 * the SL/TP sweep, say — skipped everything after it, including margin
 * stop-out and negative-balance protection. And because the same input threw
 * on the next tick too, the protections stayed off indefinitely while the only
 * evidence was one unattributed "tick error" line every 5 seconds. A sweep
 * that breaks must not be able to disable liquidation.
 */
const tick = async () => {
  if (running) return;
  running = true;
  for (const [name, run] of TICK_STEPS) {
    try {
      await run();
    } catch (e) {
      console.error(`[Worker] step "${name}" failed:`, e.message);
    }
  }
  running = false;
};

/**
 * Subscription expiry sweep (low-cadence — runs hourly).
 *
 * A subscription whose `expiresAt` is in the past is treated as a
 * payment failure: the user is moved to the FREE plan and their
 * trading accounts are re-enforced (excess accounts get suspended).
 *
 * Suspended accounts can still WITHDRAW and view 3 months of history —
 * those rules live in the orderRouter and history endpoints, not here.
 */
const sweepExpiredSubscriptions = async () => {
  const { Subscription, Plan } = require('../models/Subscription');
  const subscriptionService = require('./subscriptionService');

  const now = new Date();
  // Only act on subs that are ACTIVE/TRIAL on a paid plan with a past
  // expiry. CANCELLED rows already had their downgrade applied on cancel.
  const expired = await Subscription.find({
    status: { $in: ['ACTIVE', 'TRIAL'] },
    expiresAt: { $ne: null, $lt: now },
    planCode: { $ne: 'FREE' },
  }).limit(200);

  if (!expired.length) return;
  console.log(`[Worker] subscription expiry sweep: ${expired.length} subscription(s) to downgrade`);

  for (const sub of expired) {
    try {
      // Postpaid plans are billed monthly by billPostpaid(), NOT this fixed-date
      // expiry flow (their monthlyPrice is 0, so they'd wrongly downgrade). If
      // one slipped in with a stale expiry, clear it (seed a billing anchor if
      // missing) and skip.
      // Plans are per broker: look the code up in this user's broker's catalogue.
      const { runAsUserTenant } = require('./tenantService');
      const ppPlan = await runAsUserTenant(sub.userId,
        () => Plan.findOne({ code: sub.planCode }).select('features').lean());
      if (ppPlan?.features?.postPaid) {
        await Subscription.updateOne(
          { _id: sub._id },
          { $set: { expiresAt: null, ...(sub.nextBillingAt ? {} : { nextBillingAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) }) } },
        );
        continue;
      }
      // ── Auto-renew attempt — Main Wallet, then Trading if enabled.
      //    The Bonus Wallet is NEVER charged. Only runs when the user
      //    enabled auto-renew on their Main Wallet. On success we renew the
      //    same plan and skip the downgrade; on failure the account enters a
      //    grace period (soft downgrade keeps withdrawals + history).
      try {
        const subscriptionWalletService = require('./subscriptionWalletService');
        const mainW = await subscriptionWalletService.getOrCreate(sub.userId);
        if (mainW.autoRenew) {
          const plan = await runAsUserTenant(sub.userId,
            () => Plan.findOne({ code: sub.planCode, isActive: true }).lean());
          const cycle = sub.billingCycle || 'MONTHLY';
          const price = plan ? (cycle === 'YEARLY' ? Number(plan.yearlyPrice || 0) : Number(plan.monthlyPrice || 0)) : 0;
          if (plan && price > 0) {
            const ref = await subscriptionService.chargePlan({
              userId: sub.userId, amount: price,
              note: `Auto-renew · ${plan.name} (${cycle.toLowerCase()})`,
              planCode: sub.planCode, billingCycle: cycle,
            });
            await subscriptionService.subscribe({ userId: sub.userId, planCode: sub.planCode, billingCycle: cycle, paymentRef: ref });
            try {
              const { AuditLog, Notification } = require('../models/index');
              await AuditLog.create({ actorId: sub.userId, actorRole: 'SYSTEM', action: 'SUBSCRIPTION_AUTO_RENEW', targetType: 'SUBSCRIPTION', targetId: String(sub._id), metadata: { planCode: sub.planCode, amount: String(price), source: ref?.provider } });
              await Notification.create({ userId: sub.userId, type: 'SUBSCRIPTION_RENEWED', title: 'Subscription renewed', message: `Your ${plan.name} plan was auto-renewed from your Main Wallet.`, channels: ['IN_APP', 'EMAIL'] });
            } catch (_) { /* best-effort */ }
            notifyUser(String(sub.userId), 'subscription', { event: 'AUTO_RENEWED', plan: sub.planCode });
            continue; // renewed — skip downgrade
          }
        }
      } catch (renewErr) {
        // Insufficient Main (+Trading) balance → grace period + notify.
        // NEVER fall back to the Bonus Wallet.
        try {
          const { Notification } = require('../models/index');
          await Notification.create({
            userId: sub.userId, type: 'SUBSCRIPTION_RENEW_FAILED',
            title: 'Auto-renew failed — top up your Main Wallet',
            message: `We couldn't auto-renew your ${sub.planCode} plan: insufficient Main Wallet balance. Top up your Main Wallet and re-subscribe to keep your plan. You can still withdraw funds.`,
            channels: ['IN_APP', 'EMAIL'],
          });
        } catch (_) { /* best-effort */ }
      }

      // Mark the failed sub EXPIRED so we don't re-process it. The
      // subsequent subscribe() to FREE will overwrite the same row.
      sub.status = 'EXPIRED';
      sub.cancelledAt = now;
      sub.cancelReason = 'Payment failed / subscription expired — auto-downgraded to FREE';
      await sub.save();

      // Re-subscribe to FREE. This triggers leverage + plan-enforcement
      // hooks inside subscriptionService.subscribe (suspends excess).
      await subscriptionService.subscribe({
        userId: sub.userId,
        planCode: 'FREE',
        billingCycle: 'MONTHLY',
        paymentRef: {
          provider: 'AUTO',
          transactionId: `auto-downgrade-${sub._id}`,
          amount: '0',
          paidAt: now,
        },
      });

      // Notify the user (best-effort).
      try {
        const { Notification } = require('../models/index');
        await Notification.create({
          userId: sub.userId,
          type: 'SUBSCRIPTION_DOWNGRADED',
          title: 'Subscription downgraded to Free',
          message: 'Your paid subscription has expired or payment failed. You are now on the Free plan. Some accounts may be suspended until you re-subscribe — you can still withdraw funds and view 3 months of history.',
          channels: ['IN_APP', 'EMAIL'],
        });
      } catch (_) { /* notifications are best-effort */ }

      notifyUser(String(sub.userId), 'subscription', {
        event: 'AUTO_DOWNGRADED',
        from: sub.planCode,
        to: 'FREE',
        reason: 'expired',
      });
    } catch (e) {
      console.error(`[Worker] subscription downgrade failed for sub ${sub._id}:`, e.message);
    }
  }
};

// ─── Monthly partner-tier recalculation ──────────────────────────────
// Partner tiers are driven by the PREVIOUS calendar month's referral
// trading volume and must be recomputed on the 1st of each month, then
// held fixed for the whole month. We pigg-back on the hourly slow-tick:
// when the calendar month changes (or on first boot) we refresh every
// partner's tier snapshot. Reads also self-heal lazily, so this is a
// proactive sweep — even a missed run is corrected on the next read.
let _lastTierMonth = null;
const monthKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
const recalcPartnerTiersIfNewMonth = async () => {
  // The Partner / IB program is off platform-wide by default (config/features).
  if (!require('../config/features').PARTNER_PROGRAM) return;
  const m = monthKey(new Date());
  if (_lastTierMonth === m) return;
  try {
    const partnerService = require('./partnerService');
    const n = await partnerService.recalcAllPartnerTiers();
    _lastTierMonth = m;
    console.log(`[Worker] partner tier monthly recalculation done for ${m} (${n} partners)`);
  } catch (e) {
    console.error('[Worker] partner tier recalculation failed:', e.message);
  }
};

// Daily pre-market refresh of Dhan instruments (F&O tokens roll each series +
// new expiries appear). Runs once/day in the 07:00–09:59 IST window. No-op
// unless Dhan is configured. Idempotent via the IST day guard.
let _lastDhanSyncDay = null;
const syncDhanDaily = async () => {
  // Run whenever an Indian feed is configured — the scrip-master CSV is FREE
  // (no Dhan creds needed), so an Upstox/Yahoo-only setup must still get the
  // daily instrument refresh. (Previously gated on Dhan creds → never ran for
  // Upstox users.)
  const indianActive = process.env.INDIAN_FEED
    || (process.env.DHAN_CLIENT_ID && process.env.DHAN_ACCESS_TOKEN);
  if (!indianActive) return;
  const f = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit',
  });
  const p = {}; for (const x of f.formatToParts(new Date())) p[x.type] = x.value;
  const day = `${p.year}-${p.month}-${p.day}`;
  const hour = Number(p.hour) === 24 ? 0 : Number(p.hour);
  if (hour < 7 || hour >= 10) return;          // pre-market window only
  if (_lastDhanSyncDay === day) return;        // already synced today
  _lastDhanSyncDay = day;
  try {
    const r = await require('./dhanInstrumentSync').syncAll();
    console.log(`[Worker] Dhan instrument sync: ${r.ops} contracts (upserted ${r.upserted}, modified ${r.modified}, optKept ${r.optKept ?? '-'})`);
    // MCX commodity futures (separate, lightweight).
    try {
      const mc = await require('./mcxSync').syncMcxFutures();
      console.log(`[Worker] MCX futures sync: kept ${mc.kept} (deactivated ${mc.deactivated})`);
    } catch (e) { console.error('[Worker] MCX sync failed:', e.message); }
    // Ensure the Indian INDEX spot tiles (NIFTY/BANKNIFTY/FINNIFTY/MIDCPNIFTY/
    // SENSEX) exist so they show + tick live alongside their F&O contracts.
    try {
      const ix = await require('./indianIndices').ensureIndianIndices();
      console.log(`[Worker] Indian index spots: ensured ${ix.total} (inserted ${ix.inserted}, updated ${ix.updated})`);
    } catch (e) { console.error('[Worker] index-spot ensure failed:', e.message); }
    // Upstox feed: map F&O + MCX contracts to Upstox instrument_keys so the feed
    // serves real prices (not spot-proxy/intrinsic). Tokens roll each series.
    if ((process.env.INDIAN_FEED || '').toLowerCase() === 'upstox') {
      try {
        const m = await require('./upstoxFnoMap').mapFnoKeys();
        console.log(`[Worker] Upstox F&O map: matched ${m.matched}/${m.fno} (updated ${m.updated})`);
      } catch (e) { console.error('[Worker] Upstox F&O map failed:', e.message); }
    }
  } catch (e) {
    console.error('[Worker] Dhan instrument sync failed:', e.message);
    _lastDhanSyncDay = null;                    // retry next slow-tick
  }
};

let _tickHandle = null;
let _slowTickHandle = null;
/**
 * Postpaid usage billing — bills each active postpaid subscriber once per cycle
 * (checked hourly). Bill = max(minimumMonthlyFee, perDevicePerMonth × devices +
 * perAccountPerMonth × accounts), where devices = distinct logged-in devices
 * (refresh tokens) and accounts = the user's REAL (non-demo) active trading
 * accounts. Charged from the Main Wallet via subscriptionService.chargePlan.
 * The anchor is advanced optimistically via an atomic claim so a concurrent
 * tick can't double-charge; on insufficient funds it retries in ~2 days (grace).
 */
const billPostpaid = async () => {
  const { Plan, Subscription } = require('../models/Subscription');
  const User = require('../models/User');
  const TradingAccount = require('../models/TradingAccount');
  const subscriptionService = require('./subscriptionService');
  const { Notification } = require('../models/index');

  const now = new Date();
  const due = await Subscription.find({ status: 'ACTIVE', nextBillingAt: { $ne: null, $lte: now } }).limit(200).lean();
  if (!due.length) return;

  const UNIT_MS = { MINUTES: 60 * 1000, HOURS: 60 * 60 * 1000, DAYS: 24 * 60 * 60 * 1000 };
  const cycleMs = (plan) => {
    const unit = UNIT_MS[plan.billingDays?.unit] || UNIT_MS.DAYS;
    const monthly = Number(plan.billingDays?.monthly) > 0 ? Number(plan.billingDays.monthly) : 30;
    return monthly * unit;
  };

  for (const sub of due) {
    const plan = await Plan.findById(sub.planId).lean();
    if (!plan?.features?.postPaid) {
      // Stray anchor on a non-postpaid plan — clear it so we stop re-checking.
      await Subscription.updateOne({ _id: sub._id }, { $set: { nextBillingAt: null } });
      continue;
    }
    const rates = plan.postPaidRates || {};
    const user = await User.findById(sub.userId).select('refreshTokens').lean();
    const devices = new Set((user?.refreshTokens || []).map((t) => t.deviceInfo || 'Unknown')).size;
    const accounts = await TradingAccount.countDocuments({
      userId: sub.userId, isActive: true, accountType: { $nin: ['DEMO', 'VIRTUAL'] },
    });
    const usage = Number(rates.perDevicePerMonth || 0) * devices + Number(rates.perAccountPerMonth || 0) * accounts;
    const bill = Math.max(Number(rates.minimumMonthlyFee || 0), usage);
    const nextAt = new Date(new Date(sub.nextBillingAt).getTime() + cycleMs(plan));

    // Atomic claim — advance the anchor first so a concurrent tick can't double-bill.
    const claimed = await Subscription.findOneAndUpdate(
      { _id: sub._id, nextBillingAt: sub.nextBillingAt },
      { $set: { nextBillingAt: nextAt } },
    );
    if (!claimed) continue;

    if (!(bill > 0)) continue; // nothing to charge this cycle

    const note = `Postpaid usage · ${devices} device(s) + ${accounts} account(s) (min $${rates.minimumMonthlyFee || 0})`;
    try {
      // A postpaid bill is still a charge for a plan — the amount varies,
      // the plan it is billed under does not.
      const pay = await subscriptionService.chargePlan({
        userId: sub.userId, amount: bill.toFixed(2), note,
        planCode: sub.planCode, billingCycle: sub.billingCycle || 'MONTHLY',
      });
      await Subscription.updateOne({ _id: sub._id }, { $set: { lastPayment: { ...pay, amount: bill.toFixed(2), currency: rates.currency || 'USD' } } });
      try {
        await Notification.create({
          userId: sub.userId, type: 'SUBSCRIPTION_RENEWED',
          title: 'Postpaid bill charged',
          message: `$${bill.toFixed(2)} charged from your Main Wallet — ${devices} device(s) + ${accounts} account(s) this cycle.`,
          channels: ['IN_APP', 'EMAIL'],
        });
      } catch (_) { /* best-effort */ }
      notifyUser(String(sub.userId), 'subscription', { event: 'POSTPAID_CHARGED', amount: bill.toFixed(2), devices, accounts });
      console.log(`[Worker] postpaid: charged $${bill.toFixed(2)} to ${sub.userId} (${devices}d / ${accounts}a)`);
    } catch (e) {
      // Insufficient funds → retry in ~2 days + notify. Keeps the plan active
      // (grace) rather than downgrading immediately.
      await Subscription.updateOne({ _id: sub._id }, { $set: { nextBillingAt: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000) } });
      try {
        await Notification.create({
          userId: sub.userId, type: 'SUBSCRIPTION_RENEW_FAILED',
          title: 'Postpaid bill due — top up your Main Wallet',
          message: `We couldn't charge your $${bill.toFixed(2)} postpaid usage bill: insufficient Main Wallet balance. Top up to avoid service interruption.`,
          channels: ['IN_APP', 'EMAIL'],
        });
      } catch (_) { /* best-effort */ }
      notifyUser(String(sub.userId), 'subscription', { event: 'POSTPAID_DUE', amount: bill.toFixed(2) });
      console.warn(`[Worker] postpaid: charge failed for ${sub.userId}: ${e.message}`);
    }
  }
};

/**
 * FAST RISK SWEEP — the only job that cannot wait five seconds.
 *
 * The main tick does eleven things and runs every 5s. A leveraged position can
 * travel from healthy to well past zero inside one of those gaps, which is
 * exactly how a $100 account ends up $30 in the red: nothing looked at it while
 * it happened. This sweep does ONE thing, so it can run an order of magnitude
 * more often — check equity for accounts that actually hold positions, and stop
 * out the moment it reaches zero.
 *
 * It shares stopOutAccount() with the main tick rather than duplicating the
 * logic, and every step in there is status-guarded, so the two racing on the
 * same account is safe: whichever arrives first does the work, the other finds
 * it already done.
 *
 * `_riskBusy` keeps a slow pass (many accounts, many closes) from stacking up
 * behind itself.
 */
let _riskHandle = null;
let _riskBusy = false;

const riskSweep = async () => {
  if (_riskBusy) return;
  _riskBusy = true;
  try {
    const accountIds = await Position.distinct('accountId', { status: POSITION_STATUS.OPEN });
    for (const accId of accountIds) {
      try {
        const account = await TradingAccount.findById(accId);
        if (!account) continue;
        const metrics = await riskService.calculateAccountMetrics(account.userId, accId, account.baseCurrency);

        // Persist each position's floating P&L.
        //
        // Position.unrealizedPnl is documented as "updated by the risk engine"
        // and defaults to '0' — but NOTHING ever wrote it. riskService computes
        // it in memory and leaves a "persist via cron" note for a cron that was
        // never built. Every admin surface sums that field ($unrealizedPnl), so
        // they were all summing zero: the admin account list showed
        // `equity = balance + 0`, i.e. the FIXED balance wearing the equity
        // label, and platform-wide floating P&L totals read as flat.
        //
        // This sweep already computes the exact number, for every account that
        // has open positions, every RISK_SWEEP_MS. Writing it costs one bulk
        // update and makes every existing reader correct without any of them
        // changing — no second balance system, no duplicated P&L maths.
        if (metrics.positions.length) {
          try {
            await Position.bulkWrite(
              metrics.positions.map((p) => ({
                updateOne: {
                  filter: { _id: p._id },
                  update: { $set: { unrealizedPnl: String(p.unrealizedPnl || '0') } },
                },
              })),
              { ordered: false }
            );
          } catch (e) {
            console.error(`[Worker] unrealizedPnl persist failed for ${accId}:`, e.message);
          }
        }

        // Push the live summary from HERE too, not just the 5s tick. This is
        // what the account chip and terminal read, and a floating balance that
        // only refreshes every 5 seconds is not a floating balance. Same
        // payload shape, keyed by account so a switch can't cross wires.
        notifyUser(String(account.userId), 'account', {
          type: 'METRICS',
          accountId: String(accId),
          currency: account.baseCurrency,
          balance: metrics.balance,
          equity: metrics.equity,
          usedMargin: metrics.usedMargin,
          freeMargin: metrics.freeMargin,
          unrealizedPnl: metrics.unrealizedPnl,
          marginLevel: metrics.marginLevel,
          openPositions: metrics.positions.length,
          status: account.status,
          at: new Date().toISOString(),
        });

        if (!lte(metrics.equity, '0')) continue;

        const closed = await stopOutAccount(account, accId, metrics);
        if (!closed.length) continue;
        console.log(`[Worker] STOP-OUT (fast sweep): account ${account.accountNumber}, ${closed.length} position(s), equity ${metrics.equity}`);
        await MarginCall.create({
          userId: account.userId,
          accountId: accId,
          type: 'STOP_OUT',
          marginLevel: metrics.marginLevel,
          equity: metrics.equity,
          usedMargin: metrics.usedMargin,
          actionTaken: 'POSITIONS_LIQUIDATED',
          closedPositionIds: closed,
        });
        notifyUser(String(account.userId), 'notifications', {
          type: 'STOP_OUT',
          accountId: String(accId),
          message: `Equity reached zero — all ${closed.length} open position(s) were closed and your balance was settled at zero.`,
        });
      } catch (e) {
        // One bad account must not stop the sweep for everyone else.
        console.error(`[Worker] risk sweep failed for account ${accId}:`, e.message);
      }
    }
  } finally {
    _riskBusy = false;
  }
};

const start = (intervalMs = 5000) => {
  if (_tickHandle) return; // already running — idempotent for hot-reload safety
  console.log('[Worker] Background worker started (STOP, LIMIT, SL/TP, trailing, OCO, margin, neg-balance, alerts, auto-switch every 5s)');
  _tickHandle = setInterval(tick, intervalMs);

  // Equity-zero stop-out, checked far more often than the main tick.
  const riskMs = Number(process.env.RISK_SWEEP_MS) || 500;
  _riskHandle = setInterval(riskSweep, riskMs);
  console.log(`[Worker] Fast risk sweep started (equity<=0 stop-out every ${riskMs}ms)`);

  // Hourly low-cadence sweep for subscription expiry. Runs once on boot
  // (5s delay so DB is ready) then every hour. Separate handle so a
  // long-running expiry sweep can't starve the fast tick.
  const slowTick = async () => {
    try {
      await sweepExpiredSubscriptions();
      await billPostpaid();
      await recalcPartnerTiersIfNewMonth();
      await syncDhanDaily();
      await applyCorporateActions();
    } catch (e) {
      console.error('[Worker] slow-tick error:', e.message);
    }
  };
  setTimeout(slowTick, 5000);
  _slowTickHandle = setInterval(slowTick, 60 * 60 * 1000);
};

// Called from server.js on graceful shutdown — stops scheduling new ticks.
// An in-flight tick is allowed to complete (closing orders mid-flight
// must finish so we don't strand a position in CLOSING state).
const stop = () => {
  if (_tickHandle) {
    clearInterval(_tickHandle);
    _tickHandle = null;
    console.log('[Worker] Background worker stopped');
  }
  if (_riskHandle) {
    clearInterval(_riskHandle);
    _riskHandle = null;
  }
  if (_slowTickHandle) {
    clearInterval(_slowTickHandle);
    _slowTickHandle = null;
  }
};

module.exports = {
  start, stop, setBroadcaster,
  _checkMaxHolding: checkMaxHolding,
  _checkCorporateActionSquareOff: checkCorporateActionSquareOff,
  // For tests (tests/tradingRulesEnforcement.test.js).
  _triggerLimitOrders: triggerLimitOrders,
  _triggerStopOrders: triggerStopOrders,
  _checkSlTp: checkSlTp,
  _submit,
};
