/**
 * orderReconciliation.service.js — keeps the UNIFIED `Order` record honest
 * against the broker (spec's OrderReconciliationService + Order Status Sync).
 *
 * Broker orders are placed by brokerExecution.service into the shared `Order`
 * collection. Their true state, however, lives at the broker (fills, partials,
 * cancels, rejections). This service is the two-way sync that reflects that
 * truth back into `Order`:
 *
 *   1. LIVE  — DhanOrderSocket → BrokerManager → applyBrokerUpdate()  (push)
 *   2. POLL  — periodic + on-reconnect sweep → reconcileUser()        (pull)
 *
 * "Use websocket where available; fallback polling." The broker's order book is
 * the source of truth: a missed/dropped socket update is caught by the sweep.
 *
 * It updates ONLY the unified Order — never the internal wallet/margin/position
 * (broker orders don't have any). Every applied change is audited.
 */

const Order = require('../../models/Order');
const router = require('../../brokers/BrokerRouter');
const registry = require('../../brokers/registry');
const audit = require('./brokerAudit.service');
const cache = require('./cache');
const { _mapToInternalStatus } = require('../brokerExecution.service');
const marketHours = require('../marketHours');
const { BrokerError } = require('../../brokers/base/BrokerError');
const normalize = require('../../brokers/base/normalize');
const { ORDER_STATUS, EXECUTION_MODE } = require('../../config/constants');
const { EXCHANGE_SESSION_KEY, CAPABILITY, MARKET } = require('../../brokers/constants');
const logger = require('../../utils/logger');

const STAGE = audit.STAGE;

// Terminal in the internal Order enum — once here, broker updates can't move it.
const TERMINAL = [ORDER_STATUS.FILLED, ORDER_STATUS.CANCELLED, ORDER_STATUS.REJECTED];
const isTerminal = (s) => TERMINAL.includes(s);

const ENABLED = () => String(process.env.BROKER_SYNC_ENABLED || 'true').toLowerCase() === 'true';
const INTERVAL_MS = Number(process.env.BROKER_SYNC_INTERVAL_MS) || 20000;
const BATCH = Number(process.env.BROKER_SYNC_BATCH) || 50;
const LOOKBACK_HOURS = Number(process.env.BROKER_SYNC_LOOKBACK_HOURS) || 12;

let _timer = null;
let _running = false;
let _lastSweep = null;

/** WS event on the existing user `orders` channel (unified with internal orders). */
function _emit(userId, action, order) {
  try {
    require('../../websocket/server').notifyUser(String(userId), 'orders', {
      action,
      order: order.toObject ? order.toObject() : order,
      executionType: EXECUTION_MODE.A_BOOK,
      broker: order.broker,
    });
  } catch (_) { /* best-effort */ }
}

const _action = (status) => {
  switch (status) {
    case ORDER_STATUS.FILLED: return 'filled';
    case ORDER_STATUS.PARTIALLY_FILLED: return 'partial';
    case ORDER_STATUS.CANCELLED: return 'cancelled';
    case ORDER_STATUS.REJECTED: return 'rejected';
    default: return 'updated';
  }
};

// ── Protective levels (stop loss / take profit) ──────────────────────
//
// A broker Order recorded the levels we SENT at placement and nothing ever moved
// them again — they were write-once. So the moment the trader did what our own
// refusals tell them to do ("…set it in your <broker> account",
// BROKER_ORDER_NOT_MODIFIABLE: "Modify or cancel it from the Broker Terminal"),
// the platform went on displaying a stop the broker no longer holds. A stale
// stop reads exactly like a live one.
//
// Of the two ways out — sync it, or stop showing a value we cannot keep current
// — syncing is the right one, because the broker's book is ALREADY the source of
// truth on this record for status and fills and we already pull it every sweep.
// Hiding the field instead would throw away information the trader needs on the
// one path (MetaApi) where the stop is real, to fix a staleness the same poll
// can simply correct.
//
// Only WORKING orders are synced, and that is deliberate rather than an
// oversight: applyBrokerUpdate returns early on a terminal order and
// reconcileUser never loads one, so on a FILLED order these fields stay as the
// history of what went out with it — while the protection that is actually live
// has moved to the POSITION, which carries the broker's own levels (see
// metaapi/mappers.toPosition).

/**
 * Does this broker's adapter provably carry protective levels, in both
 * directions? Read opt-IN, like every other stop-related check on this feature:
 * an unregistered broker, or a descriptor that says nothing, answers NO.
 */
function _declaresProtectiveStops(broker) {
  try {
    const d = registry.get(broker);
    return !!(d.capabilities && d.capabilities[CAPABILITY.PROTECTIVE_STOPS] === true);
  } catch (_) {
    return false; // unknown code — the dispatch below raises the precise error
  }
}

/**
 * What this broker update would change about the order's protective levels:
 * `{ stopLoss?, takeProfit? }`, or null when it changes nothing.
 *
 * Asymmetric on purpose. A positive level the broker reports is a FACT, so take
 * it from any adapter. CLEARING one is not a fact unless the adapter actually
 * reports levels: every other adapter passes nothing, which normalizes to null,
 * and reading that silence as "the user removed their stop" would wipe a real
 * stop off the screen — the precise failure this whole feature exists to avoid.
 * PROTECTIVE_STOPS is the same opt-IN flag that decides whether a stop may be
 * sent at all (brokerExecution.placeOrder), so only a broker that declares it
 * can have put a value in this row to begin with.
 *
 * Levels are compared as NUMBERS so a broker echoing '1.08500' against our
 * stored '1.085' is not mistaken for the user having moved their stop.
 */
function _protectiveChanges(order, update, broker) {
  const authoritative = _declaresProtectiveStops(broker);
  const out = {};
  for (const key of ['stopLoss', 'takeProfit']) {
    const remote = normalize.coerce.protective(update[key]);
    const local = normalize.coerce.protective(order[key]);
    if (remote != null) {
      if (remote !== local) out[key] = String(remote);
    } else if (authoritative && local != null) {
      out[key] = null;
    }
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Apply one normalized broker order update to the unified Order.
 *
 * @param {object} p { userId, broker, update (normalize.order), source }
 * @returns {Promise<object|null>} the client view of the order (or {external:true})
 */
async function applyBrokerUpdate({ userId, broker, update, source = 'WEBSOCKET' }) {
  if (!update) return null;
  const code = String(broker).toUpperCase();

  // Match by OUR wire id (Order.brokerClientOrderId) first — most reliable;
  // fall back to the broker's order id. Both branches are scoped to this user
  // AND this broker deliberately: the client key is caller-supplied (the
  // Idempotency-Key header reaches INTERNAL orders too), and MT echoes back
  // whatever clientId a trade opened by hand in the terminal carries. An
  // unscoped lookup could therefore land a broker fill on an internal order —
  // one with a wallet lock and a Position behind it, neither of which anything
  // on this path settles, leaving margin locked against a fill that never was.
  //
  // The second `$or` arm is for rows written before the wire id had its own
  // field, when it was stored in idempotencyKey. Restricted to rows where the
  // new field is unset, so a current row is never matched on its free-form
  // client token — that token is whatever the browser chose and could collide
  // with a real wire id.
  const query = update.clientOrderId
    ? {
      userId,
      broker: code,
      $or: [
        { brokerClientOrderId: String(update.clientOrderId) },
        { brokerClientOrderId: null, idempotencyKey: String(update.clientOrderId) },
      ],
    }
    : { userId, broker: code, brokerOrderId: String(update.orderId) };
  const order = await Order.findOne(query);

  if (!order) {
    // An order not placed through the unified platform (broker app, or a legacy
    // record). We don't synthesize an Order row — just forward it to the UI.
    audit.log({
      userId, broker: code, stage: STAGE.WEBSOCKET, action: 'orderUpdate:external', level: 'debug',
      brokerOrderId: update.orderId, message: 'Update for an order not in the unified Order table',
    });
    return { ...update, external: true };
  }
  if (String(order.userId) !== String(userId)) return null; // defensive ownership

  if (isTerminal(order.status)) return order; // terminal is final — ignore late updates

  const newStatus = _mapToInternalStatus(update.status);
  const fromStatus = order.status;

  order.brokerStatus = update.status || order.brokerStatus;
  order.status = newStatus;
  if (update.filledQty != null) order.filledQuantity = String(update.filledQty);
  if (update.averagePrice) order.avgFillPrice = String(update.averagePrice);
  if (update.exchangeOrderId) order.brokerOrderId = order.brokerOrderId || update.orderId;
  order.reconStatus = 'IN_SYNC';
  order.lastSyncAt = new Date();
  if (newStatus === ORDER_STATUS.FILLED) order.filledAt = order.filledAt || new Date();
  if (newStatus === ORDER_STATUS.CANCELLED) order.cancelledAt = order.cancelledAt || new Date();
  if (newStatus === ORDER_STATUS.REJECTED && update.statusMessage) order.rejectionReason = update.statusMessage;
  // The broker's levels win over the ones we recorded at placement.
  const levels = _protectiveChanges(order, update, code);
  if (levels) order.set(levels);
  await order.save();

  if (levels) {
    // Audited like a status transition rather than saved quietly: a stop moving
    // or disappearing changes the trader's risk as much as a fill does, and
    // this is the only record that it was the BROKER that moved it, not us.
    audit.log({
      userId, broker: code, stage: STAGE.SYNC, action: 'orderUpdate:protectiveLevels',
      clientOrderId: order.brokerClientOrderId || order.idempotencyKey, brokerOrderId: order.brokerOrderId,
      message: 'Protective levels updated from the broker book',
      payload: { source, levels },
    });
  }
  if (fromStatus !== newStatus) {
    audit.transition({
      clientOrderId: order.brokerClientOrderId || order.idempotencyKey, userId, broker: code, brokerOrderId: order.brokerOrderId,
      fromStatus, toStatus: newStatus, source, actor: 'BROKER',
      message: update.statusMessage || null,
    });
  }
  if (isTerminal(newStatus)) await cache.invalidateUser(userId, code).catch(() => {});
  _emit(userId, _action(newStatus), order);
  return order.toObject();
}

/**
 * Pull one user's broker order book and apply any differences to their unified
 * Orders. Runs on socket (re)connect and in the periodic sweep.
 */
async function reconcileUser({ userId, broker, reason = 'manual' }) {
  const code = String(broker).toUpperCase();

  const open = await Order.find({
    userId,
    broker: code,
    status: { $nin: TERMINAL },
    updatedAt: { $gte: new Date(Date.now() - LOOKBACK_HOURS * 60 * 60 * 1000) },
  });
  if (!open.length) return { checked: 0, updated: 0 };

  let rows;
  try {
    rows = await router.queries.orders({ userId, broker: code }, {});
    rows = rows && rows.orders ? rows.orders : rows; // dispatch returns rows; queries.orders wraps { orders }
  } catch (err) {
    const e = BrokerError.from(err, code);
    audit.log({
      userId, broker: code, stage: STAGE.SYNC, action: 'reconcile', level: 'warn',
      message: `Reconcile failed: ${e.message}`, payload: { reason, code: e.code },
    });
    return { checked: open.length, updated: 0, error: e.code };
  }

  const byBrokerId = new Map();
  const byClientId = new Map();
  for (const r of rows || []) {
    if (r.orderId) byBrokerId.set(String(r.orderId), r);
    if (r.clientOrderId) byClientId.set(String(r.clientOrderId), r);
  }

  let updated = 0;
  for (const local of open) {
    // Same precedence as applyBrokerUpdate: the wire id we sent, then the
    // legacy field for rows placed before it existed, then the broker's id.
    const remote = (local.brokerClientOrderId && byClientId.get(local.brokerClientOrderId))
      || (!local.brokerClientOrderId && byClientId.get(local.idempotencyKey))
      || (local.brokerOrderId ? byBrokerId.get(String(local.brokerOrderId)) : null);
    if (!remote) {
      // Non-terminal locally but absent from the broker book — flag for review.
      if (local.reconStatus !== 'MISMATCH') { local.reconStatus = 'MISMATCH'; local.lastSyncAt = new Date(); await local.save().catch(() => {}); }
      continue;
    }
    const mapped = _mapToInternalStatus(remote.status);
    // Status and fill alone no longer decide "nothing changed". A protective
    // level is exactly the thing that moves while an order sits working at the
    // broker, identical in every other respect — skipping on those two would
    // mean the poll could never once notice the edit it exists to catch.
    if (mapped === local.status
      && String(remote.filledQty ?? 0) === String(local.filledQuantity ?? 0)
      && !_protectiveChanges(local, remote, code)) continue;
    await applyBrokerUpdate({ userId, broker: code, update: remote, source: 'POLL' });
    updated++;
  }

  if (updated) {
    audit.log({
      userId, broker: code, stage: STAGE.SYNC, action: 'reconcile',
      message: `Reconciled ${updated} order(s) from the broker book`, payload: { reason, checked: open.length },
    });
  }
  return { checked: open.length, updated };
}

/**
 * Which broker markets are trading right now.
 *
 * The sweep used to ask one question — "is any Indian exchange open?" — and
 * skip entirely when the answer was no. FOREX is broker-routable too and runs
 * Sun 22:00 → Fri 22:00 UTC, roughly 120 hours a week against the Indian
 * cash session's ~31. So for most of the forex week the ONLY thing keeping a
 * MetaApi order in step with the broker was the WebSocket — and the sweep
 * exists precisely because a socket update can be missed or dropped. An order
 * filled at 03:00 IST stayed PENDING on the platform until the Indian market
 * opened, with the trader's screen showing a position that was not there.
 *
 * Each market is now gated on its OWN session, and the sweep only skips when
 * every one of them is shut.
 */
function _openMarkets(at = new Date()) {
  const out = [];
  if (['NSE', 'BSE', 'MCX'].some((ex) => marketHours.isExchangeOpen(EXCHANGE_SESSION_KEY[ex] || ex, at))) {
    out.push(MARKET.INDIAN);
  }
  if (marketHours.getCategorySession('FOREX', at).isOpen) out.push(MARKET.FOREX);
  if (marketHours.getCategorySession('CRYPTO', at).isOpen) out.push(MARKET.CRYPTO);
  return out;
}

/** One market-gated sweep across users with open broker Orders. */
async function sweep() {
  if (_running) return { skipped: 'already-running' };
  _running = true;
  const startedAt = Date.now();
  try {
    const openMarkets = _openMarkets();
    if (!openMarkets.length) return { skipped: 'markets-closed' };

    const targets = await Order.aggregate([
      {
        $match: {
          broker: { $ne: null },
          status: { $nin: TERMINAL },
          updatedAt: { $gte: new Date(Date.now() - LOOKBACK_HOURS * 60 * 60 * 1000) },
          // Only the markets that are actually trading. `null` is included
          // deliberately: rows written before the market tag existed cannot be
          // placed in a session, and leaving an untagged order unreconciled
          // forever is worse than polling for it out of hours. The LOOKBACK
          // window and BATCH still bound the work.
          market: { $in: [...openMarkets, null] },
        },
      },
      { $group: { _id: { userId: '$userId', broker: '$broker' }, count: { $sum: 1 }, oldest: { $min: '$updatedAt' } } },
      { $sort: { oldest: 1 } },
      { $limit: BATCH },
    ]);

    let updated = 0;
    for (const t of targets) {
      try {
        const res = await reconcileUser({ userId: t._id.userId, broker: t._id.broker, reason: 'sweep' });
        updated += res.updated || 0;
      } catch (err) {
        logger.warn('[broker] recon sweep target failed', { userId: String(t._id.userId), broker: t._id.broker, err });
      }
    }
    _lastSweep = {
      at: new Date().toISOString(), markets: openMarkets, targets: targets.length, updated,
      durationMs: Date.now() - startedAt,
    };
    return _lastSweep;
  } finally {
    _running = false;
  }
}

function start() {
  if (_timer) return;
  if (!ENABLED()) { logger.info('[broker] order reconciliation disabled (BROKER_SYNC_ENABLED=false)'); return; }
  _timer = setInterval(() => { sweep().catch((e) => logger.warn('[broker] recon sweep failed', { err: e })); }, INTERVAL_MS);
  if (_timer.unref) _timer.unref();
  logger.info('[broker] order reconciliation started', { intervalMs: INTERVAL_MS, batch: BATCH });
}

function stop() { if (_timer) { clearInterval(_timer); _timer = null; } }

const health = () => ({ enabled: ENABLED(), running: _running, intervalMs: INTERVAL_MS, lastSweep: _lastSweep });

module.exports = { applyBrokerUpdate, reconcileUser, sweep, start, stop, health, _openMarkets /* exported for tests */ };
