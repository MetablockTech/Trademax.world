const Order = require('../models/Order');
const Instrument = require('../models/Instrument');
const TradingAccount = require('../models/TradingAccount');
const Position = require('../models/Position');
const matchingEngine = require('../matching-engine/MatchingEngine');
const { updateCandlesForTrade } = require('../services/candleService');
const orderRouter = require('../services/orderRouter.service');
const walletService = require('../services/walletService');
const Trade = require('../models/Trade');
const { sendSuccess, asyncHandler, AppError } = require('../utils/errors');
const {
  ORDER_TYPE, ORDER_SIDE, ORDER_STATUS, POSITION_STATUS, EXECUTION_MODE, ROUTING,
  ACCOUNT_TYPES,
} = require('../config/constants');
const { gt, lt, mul, div, sub, eq, add } = require('../utils/decimal');
const { applyDateRange } = require('../utils/dateRange');
const { isTopAdmin } = require('../utils/roles');

// ─── Algorooms link ──────────────────────────────────────────────────
// An ALGO access token (middleware/auth sets req.algo) is bound to ONE
// trading account. Every order it places, and every position or order it
// touches, must belong to that account; orders it places are tagged so
// reports and admins can tell strategy orders from manual ones.
const _assertAlgoAccount = (req, accountId) => {
  if (!req.algo) return;
  if (!accountId || String(accountId) !== String(req.algo.accountId)) {
    throw new AppError('This Algorooms link may only trade its linked account.', 403, 'ALGO_ACCOUNT_MISMATCH');
  }
};
/**
 * Marks positions a dealing-desk order opened or added to (`deskPlaced`), so
 * the client sees "Placed by: Desk" on trades, not only on orders. Read-time,
 * because a desk LIMIT fills later in the worker and positions carry no
 * order link. Desk orders are rare, so this is one small indexed read.
 */
const DESK_MATCH_SLACK_MS = 5000;
async function _markDeskPositions(rows) {
  const internal = (rows || []).filter((p) => p && p.accountId && !p.broker && !p.isBroker);
  if (!internal.length) return rows;
  const accountIds = [...new Set(internal.map((p) => String(p.accountId)))];
  const desk = await Order.find({
    accountId: { $in: accountIds },
    source: 'DESK',
    status: ORDER_STATUS.FILLED,
    closeOnly: { $ne: true },
    reduceOnly: { $ne: true },
  }).select('accountId symbol side positionSide createdAt updatedAt').lean();
  if (!desk.length) return rows;
  for (const p of internal) {
    const from = new Date(p.openedAt || p.createdAt).getTime() - DESK_MATCH_SLACK_MS;
    const to = p.closedAt ? new Date(p.closedAt).getTime() : Date.now();
    const hedge = p.positionSide || (p.side === 'BUY' ? 'LONG' : 'SHORT');
    p.deskPlaced = desk.some((o) => {
      if (String(o.accountId) !== String(p.accountId) || o.symbol !== p.symbol || o.side !== p.side) return false;
      if (o.positionSide && o.positionSide !== hedge) return false;
      const at = new Date(o.updatedAt || o.createdAt).getTime();
      return at >= from && at <= to;
    }) || undefined;
  }
  return rows;
}

const _orderOrigin = (req) => {
  // The dealing desk placing it for the client (adminOrdersController.deskTrade
  // runs this handler as the client and sets req.desk).
  if (req.desk) {
    return { source: 'DESK', externalRef: null, placedBy: req.desk.placedBy, deskNote: req.desk.note };
  }
  return {
    source: req.algo ? 'ALGO' : 'MANUAL',
    externalRef: req.body && req.body.externalRef ? String(req.body.externalRef).slice(0, 64) : null,
  };
};

// ─── Broker (A-book) helpers ────────────────────────────────────────
// routes/trading.js deliberately carries no broker middleware, so the places
// where /api/trading/* now reaches a REAL broker — destination='BROKER' and the
// close of a broker position — have to apply the broker module's own gates
// themselves. These mirror middleware/brokerContext.requireBrokerModule.

/** `BROKER_MODULE_ENABLED=false` switches the whole broker module off. */
const _brokerModuleEnabled = () =>
  String(process.env.BROKER_MODULE_ENABLED || 'true').toLowerCase() !== 'false';

/**
 * Refuse a broker-bound action while the module is off. 503 rather than the
 * middleware's 404: /api/trading/* genuinely exists and still serves platform
 * orders — only the broker leg is unavailable, and the caller has to be told
 * that rather than quietly receive a platform order they never asked for.
 */
const _assertBrokerModuleEnabled = (detail) => {
  if (_brokerModuleEnabled()) return;
  throw new AppError(
    `Broker connectivity is currently switched off, so ${detail}. Your platform account is unaffected.`,
    503,
    'BROKER_MODULE_DISABLED'
  );
};

/**
 * Is the Broker Terminal enabled for THIS user?
 *
 * routes/trading.js deliberately carries no broker middleware, so the gate
 * that middleware/brokerAccess.js applies to /api/broker/* has to be applied
 * by hand on every trading endpoint with a broker leg. Same rule as the
 * middleware: staff bypass, everyone else resolves their per-user override
 * against the platform default.
 *
 * Returns a boolean rather than throwing, because the two callers want
 * opposite things from a "no": a read omits the broker rows and still answers,
 * a close has to say plainly that it refused.
 */
const _hasBrokerAccess = async (req) => {
  const { ROLES } = require('../config/constants');
  if (req.user && (isTopAdmin(req.user) || req.user.role === ROLES.ADMIN)) return true;
  const brokerAccess = require('../services/broker/brokerAccess.service');
  try {
    return !!(await brokerAccess.resolveAsync(req.user ? req.user.brokerAccess : null));
  } catch (_) {
    return false; // fail closed — an unreadable setting is not permission
  }
};

const BROKER_ACCESS_DENIED_MSG =
  'The Broker Terminal is not enabled for your account. Contact support if you need access.';

// Legacy play-money tiers (the same pair the rest of the backend treats as
// demo). Used on the READ side only: a positions view scoped to a demo account
// withholds REAL broker rows unless the caller asks for them account-
// independently (`includeBroker=any`), because a client that is not expecting
// them would render a Close button that squares off real money among play
// money. A broker row carries NO accountId, so account scoping cannot exclude
// it — it has to be excluded by name.
//
// The ORDER side no longer consults this: a broker order from a demo account
// is placed like one from a live account (see placeOrder).
//
// Demo-NESS is what these test, never equality with REAL: REAL is a LEGACY tier
// (config/constants) that modern accounts no longer carry, so `=== 'REAL'` as a
// stand-in for "live" silently misses every STANDARD/PRO/FREE account.
//
// Read from ACCOUNT_TYPES rather than spelled out, so the one list this file
// trusts to keep practice money away from a real broker is the same list the
// enum defines — same shape as dashboardController's DEMO_TYPES.
const DEMO_ACCOUNT_TYPES = [ACCOUNT_TYPES.DEMO, ACCOUNT_TYPES.VIRTUAL];
const _isDemoAccount = (account) => DEMO_ACCOUNT_TYPES.includes(account && account.accountType);

// Broker positions are live broker state, not Mongo rows: unifiedPortfolio
// gives them the synthetic id `broker:CODE:EXCHANGE:SYMBOL`. Internal position
// ids are ObjectIds and never start with "broker:", so these are inert for them.
const _isBrokerPositionId = (id) => typeof id === 'string' && id.startsWith('broker:');
const _parseBrokerPositionId = (id) => {
  const parts = String(id).split(':');
  // The symbol is everything after the exchange — some venues put a ':' in it,
  // exactly as unifiedPortfolio._toUnifiedPosition assembled the id.
  return { broker: parts[1] || null, exchange: parts[2] || null, symbol: parts.slice(3).join(':') };
};

// Broker ack statuses speak the BROKER vocabulary (brokers/constants:
// CREATED/QUEUED/BROKER_ACCEPTED/FILLED/…); callers of this controller read the
// internal ORDER_STATUS enum. Mirrors brokerExecution._mapToInternalStatus but
// kept local, so the close path can't break on a private helper moving.
const _brokerStatusToInternal = (s) => {
  switch (String(s || '').toUpperCase()) {
    case 'FILLED': return ORDER_STATUS.FILLED;
    case 'PARTIALLY_FILLED': return ORDER_STATUS.PARTIALLY_FILLED;
    case 'CANCELLED': return ORDER_STATUS.CANCELLED;
    case 'REJECTED':
    case 'FAILED':
    case 'EXPIRED': return ORDER_STATUS.REJECTED;
    default: return ORDER_STATUS.PENDING;
  }
};

/**
 * Refuse a platform-side mutation of a broker position.
 *
 * There is no Position document behind a broker row, so the mutation has
 * nothing to write — but the important half is that an SL/TP stored on our
 * side would be a stop the BROKER never received: the screen would show
 * protection that does not exist. Without this the id also reaches Mongo as a
 * malformed ObjectId and the user gets an opaque 500.
 */
const _refuseBrokerPositionEdit = (id, what) => {
  if (!_isBrokerPositionId(id)) return;
  throw new AppError(
    `${what} is not available for broker positions — the change would never reach your broker. Manage this position from the Broker Terminal.`,
    400,
    'BROKER_POSITION_NOT_EDITABLE'
  );
};

/**
 * Apply the 3-month history clip to a Mongo filter for any of the user's
 * plan-suspended accounts. Returns the augmented filter.
 *
 *   - Non-suspended accounts: full history (unchanged).
 *   - Suspended accounts: only docs where `dateField` is within the last 3
 *     months are returned.
 *
 * Implementation: rewrite the filter as a $or so the two cohorts can be
 * unioned in a single query. If the caller already passed an accountId
 * that is suspended, we just stamp the date floor on the existing filter.
 */
const SUSPENDED_HISTORY_WINDOW_MS = 3 * 30 * 24 * 60 * 60 * 1000; // ~3 months
const applySuspendedHistoryClip = async (userId, filter, dateField) => {
  const suspendedAccounts = await TradingAccount.find({
    userId,
    planSuspendedAt: { $ne: null },
  })
    .select('_id')
    .lean();
  if (!suspendedAccounts.length) return filter;

  const suspendedIds = suspendedAccounts.map((a) => a._id);
  const cutoff = new Date(Date.now() - SUSPENDED_HISTORY_WINDOW_MS);

  // Caller filtered to a specific account already.
  if (filter.accountId) {
    const isSuspended = suspendedIds.some((id) => String(id) === String(filter.accountId));
    if (!isSuspended) return filter;
    const existing = filter[dateField] || {};
    const existingGte = existing.$gte ? new Date(existing.$gte) : null;
    const effectiveGte = existingGte && existingGte > cutoff ? existingGte : cutoff;
    return { ...filter, [dateField]: { ...existing, $gte: effectiveGte } };
  }

  // No specific account: split into two cohorts via $or so non-suspended
  // accounts keep full history and suspended ones get clipped.
  const suspendedClause = {
    accountId: { $in: suspendedIds },
    [dateField]: { $gte: cutoff },
  };
  const otherClause = { accountId: { $nin: suspendedIds } };
  return { ...filter, $or: [otherClause, suspendedClause] };
};

/**
 * Compute the margin that *this* order would lock, accounting for an existing
 * open position. If the order side is opposite to the position, the overlapping
 * qty is just closing — no new margin needed for that portion.
 *
 * Returns { marginAmount, refPrice, openQty } where:
 *   marginAmount = (openQty * refPrice) / leverage
 *   openQty      = qty that opens new exposure (0 if order fully closes existing)
 */
const _computeMarginToLock = async ({ instrument, side, type, qty, price, stopPrice, leverage, account, symbol }) => {
  // Reference price by type:
  //   MARKET → last traded price (best estimate of fill price)
  //   LIMIT  → user's limit price
  //   STOP   → stopPrice (the trigger), since execution happens around that level.
  //            STOP-LIMIT is conservative: pick max(stop, limit) for BUY / min for SELL
  //            so we never under-lock the worst-case fill cost.
  let refPrice;
  if (type === ORDER_TYPE.MARKET) {
    refPrice = instrument.lastPrice || '0';
  } else if (type === ORDER_TYPE.STOP) {
    if (stopPrice && price) {
      refPrice = side === 'BUY'
        ? (gt(stopPrice, price) ? stopPrice : price)
        : (lt(stopPrice, price) ? stopPrice : price);
    } else {
      refPrice = String(stopPrice || price || instrument.lastPrice || '0');
    }
  } else {
    refPrice = String(price || instrument.lastPrice || '0');
  }
  if (!gt(refPrice, '0')) return { marginAmount: '0', refPrice: '0', openQty: '0' };

  const existing = await Position.findOne({
    accountId: account._id,
    symbol,
    status: POSITION_STATUS.OPEN,
  });

  let openQty = qty;
  if (existing && existing.side !== side) {
    // Opposite side — closing/reducing first, then any remainder opens flip.
    if (gt(existing.quantity, qty) || eq(existing.quantity, qty)) openQty = '0';
    else openQty = sub(qty, existing.quantity);
  }
  const marginAmount = gt(openQty, '0') ? div(mul(openQty, refPrice), String(leverage || 1)) : '0';
  return { marginAmount, refPrice, openQty };
};

/**
 * Compute the current effective bid/ask for an instrument from its
 * lastPrice + spread config. Mirrors the client-side derivation in
 * MarketWatch so server and UI agree on the "current market".
 */
/**
 * A LIMIT price must be on the waiting side of the market — BUY below the
 * ask, SELL above the bid — or the order is not a limit at all: the trigger
 * worker (or a B-book route) fills it at once AT THAT PRICE, and the engine
 * writes its fill price into the shared mark (Instrument.lastPrice / ticker)
 * that every broker's SL/TP and stop-outs read. One client could set a
 * price of its choosing and liquidate others. Used by new orders, OCO legs
 * and edits alike.
 */
const assertLimitSide = (instrument, side, price) => {
  const { bid: curBid, ask: curAsk } = _currentBidAsk(instrument);
  const limitPx = Number(price);
  if (!Number.isFinite(limitPx) || limitPx <= 0) {
    throw new AppError('Invalid limit price', 400);
  }
  if (curAsk > 0 && side === 'BUY' && limitPx >= curAsk) {
    throw new AppError(
      `Buy limit price must be below current market price (current ask ${curAsk}).`,
      400, 'LIMIT_INVALID'
    );
  }
  if (curBid > 0 && side === 'SELL' && limitPx <= curBid) {
    throw new AppError(
      `Sell limit price must be above current market price (current bid ${curBid}).`,
      400, 'LIMIT_INVALID'
    );
  }
};

const _currentBidAsk = (instrument) => {
  const last = Number(instrument?.lastPrice || 0);
  if (!last || !Number.isFinite(last)) return { bid: 0, ask: 0 };
  const spread = Number(instrument.spreadValue || 0);
  const half = spread / 2;
  if (instrument.spreadType === 'PERCENTAGE') {
    return { bid: last * (1 - half), ask: last * (1 + half) };
  }
  return { bid: last - half, ask: last + half };
};

/**
 * Resolve a unified "LIMIT-tab" order into the underlying engine type.
 * The frontend's order panel presents only MARKET and LIMIT to the user;
 * internally a "LIMIT" with a price ABOVE the ask (for BUY) is actually
 * a breakout STOP order. This helper centralises the disambiguation so
 * the same rules apply across all entry points (REST, OCO, etc).
 *
 *   BUY:
 *     limit < ask  → 'LIMIT'   (buy on a dip)
 *     limit > ask  → 'STOP'    (buy on a breakout)
 *     limit = ask  → 'INVALID' (would fill at market — use MARKET instead)
 *
 *   SELL:
 *     limit > bid  → 'LIMIT'   (sell into strength)
 *     limit < bid  → 'STOP'    (sell on a breakdown)
 *     limit = bid  → 'INVALID'
 */
function resolveLimitTabOrderType({ side, limitPrice, currentBid, currentAsk }) {
  const price = Number(limitPrice);
  if (!Number.isFinite(price) || price <= 0) return 'INVALID';
  if (side === 'BUY') {
    if (!Number.isFinite(currentAsk) || currentAsk <= 0) return 'INVALID';
    if (price < currentAsk) return 'LIMIT';
    if (price > currentAsk) return 'STOP';
    return 'INVALID';
  }
  if (side === 'SELL') {
    if (!Number.isFinite(currentBid) || currentBid <= 0) return 'INVALID';
    if (price > currentBid) return 'LIMIT';
    if (price < currentBid) return 'STOP';
    return 'INVALID';
  }
  return 'INVALID';
}

const placeOrder = asyncHandler(async (req, res) => {
  const {
    accountId,
    symbol,
    side,
    stopLoss,
    takeProfit,
    leverage,
    idempotencyKey,
  } = req.body;
  // `quantity` may be overridden by a fixed/scheduled instrument volume lock.
  let { quantity } = req.body;
  // The frontend now sends `orderMode` ('MARKET' | 'LIMIT'); legacy callers
  // can still send `type` directly. When `orderMode === 'LIMIT'` we
  // auto-resolve the engine-level type (LIMIT vs STOP) from the price
  // direction relative to the current market — see resolveLimitTabOrderType.
  let { orderMode, type, price, stopPrice } = req.body;

  // Idempotency check.
  //
  // Scoped by userId. The key is whatever the caller chose — OrderForm sends
  // `${Date.now()}-${random}` and the Idempotency-Key header is caller-supplied
  // too — so an unscoped lookup returns ANOTHER user's entire Order document
  // (symbol, size, price, account) to anyone who guesses or replays one.
  if (idempotencyKey) {
    const existing = await Order.findOne({ userId: req.userId, idempotencyKey });
    if (existing) return sendSuccess(res, existing);
  }

  if (!symbol || typeof symbol !== 'string') throw new AppError('symbol required', 400);
  if (!accountId) throw new AppError('accountId required', 400);
  _assertAlgoAccount(req, accountId);
  if (!Object.values(ORDER_SIDE).includes(side)) throw new AppError('Invalid side', 400);
  if (quantity === undefined || quantity === null || quantity === '') {
    throw new AppError('Quantity required', 400);
  }
  if (!gt(quantity, '0')) throw new AppError('Quantity must be > 0', 400);

  const account = await TradingAccount.findOne({ _id: accountId, userId: req.userId, isActive: true });
  if (!account) throw new AppError('Account not found', 404);

  const instrument = await Instrument.findOne({ symbol: symbol.toUpperCase(), isActive: true });
  if (!instrument) throw new AppError('Instrument not active', 404);

  // ─── Execution-path fork: internal engine vs user's broker (A-book) ──
  // `destination` is the USER's choice and it defaults to PLATFORM. Only
  // destination='BROKER' sends the order to their OWN broker account (Dhan →
  // real NSE/BSE, MetaApi → real forex), where no internal wallet/margin/
  // position is touched because the broker holds the funds and positions.
  //
  // Anything else — including absent — is the internal engine even for a user
  // with a live connection. It used to be inferred from "has a connection",
  // which silently put both Indian AND forex orders on a real broker account
  // the trader was never asked about.
  //
  // Everything BELOW this block (session gate, tier guards, leverage, margin
  // lock, matching engine) is UNCHANGED and runs only for internal orders.
  {
    const { EXECUTION_PATH } = require('../config/constants');
    const marketClassifier = require('../services/marketClassifier.service');
    const destination = String(req.body.destination || 'PLATFORM').trim().toUpperCase();
    if (destination !== 'PLATFORM' && destination !== 'BROKER') {
      throw new AppError("destination must be 'PLATFORM' or 'BROKER'", 400, 'INVALID_DESTINATION');
    }

    if (destination === 'BROKER') {
      // Kill switch FIRST. `BROKER_MODULE_ENABLED=false` makes every
      // /api/broker/* route behave as if it doesn't exist; this path must not
      // be the one door left open to a real broker while ops believe the
      // module is off. Refused, never downgraded to a platform order — the
      // user chose where this order goes.
      _assertBrokerModuleEnabled('this order cannot be sent to your broker');

      // The platform account's TYPE does not decide this — a DEMO/VIRTUAL
      // account routes to the broker exactly like a live one (owner's
      // decision, 2026-09-28: "account kaisa bhi ho broker account na ruke").
      //
      // It used to be refused here with BROKER_NOT_ALLOWED_ON_DEMO. But the
      // demo balance never funds this order: brokerExecution locks no margin
      // and writes no Position, so nothing platform-side is at stake. The fill
      // is paid from the trader's OWN broker account, which they picked by
      // name for this one order — the destination is never inferred (see
      // marketClassifier: absent means PLATFORM). The account below is only
      // the Order's grouping label.
      //
      // What still gates the broker leg: the module kill switch above, the
      // Broker Terminal access check below, and assertMayTrade's admin and
      // compliance gates further down.

      // routes/trading.js deliberately carries no broker middleware, so the
      // Broker Terminal gate is applied here instead — same rule as
      // middleware/brokerAccess.js: staff bypass, everyone else resolves their
      // per-user override against the platform default. Without this, the one
      // order path that reaches a real broker is the one path that is ungated.
      if (!(await _hasBrokerAccess(req))) {
        throw new AppError(BROKER_ACCESS_DENIED_MSG, 403, 'BROKER_ACCESS_DENIED');
      }
    }

    const execPath = await marketClassifier.resolveExecutionPath({
      instrument,
      userId: req.userId,
      requestedBroker: req.body.broker,
      destination,
    });

    // Asked for the broker and it isn't available → refuse. Falling back to the
    // platform wallet would hand the user a position on an account they didn't
    // choose, which is the bug this fork exists to prevent, mirrored.
    if (execPath.requested && execPath.path !== EXECUTION_PATH.BROKER) {
      const msg = execPath.unavailableReason === marketClassifier.UNAVAILABLE.MARKET_NOT_SUPPORTED
        ? `${instrument.symbol} (${execPath.market || 'this market'}) cannot be traded through a broker — place it on your platform account.`
        : `No connected broker can trade ${instrument.symbol} (${execPath.market}). Connect a broker for this market, or place the order on your platform account.`;
      throw new AppError(msg, 400, 'DESTINATION_UNAVAILABLE');
    }

    if (execPath.path === EXECUTION_PATH.BROKER) {
      // Every ops/compliance gate on NEW exposure, applied before the handoff.
      //
      // This branch returns and never reaches orderRouter.routeOrder, which is
      // where those gates live for internal orders. Without this call an admin
      // who blocked an account, suspended it over its plan cap, stopped it out,
      // disabled an instrument, blocked a symbol for one user, or set a daily /
      // lifetime volume cap was overruled by picking "Broker" in the order
      // form — on the one venue where the fill is real money at a real exchange.
      //
      // `req.user` is the full document (auth loads it unprojected), so the
      // per-user block list is checked without a second read.
      await orderRouter.assertMayTrade({
        account,
        instrument,
        user: req.user,
        order: { side, quantity, closeOnly: false, reduceOnly: false },
      });

      const brokerExecution = require('../services/brokerExecution.service');
      return brokerExecution.placeOrder({ req, res, instrument, account, execPath });
    }
  }

  // ─── Market-session gate ────────────────────────────────────────────
  // Exchange-bound instruments (NSE/BSE/NFO/...) trade only in-session; forex/
  // commodity/index CFDs close on weekends (Fri 22:00 → Sun 22:00 UTC); crypto
  // stays 24/7. Keeps orders off stale prices when the market is shut.
  {
    const { isInstrumentTradeable } = require('../services/marketHours');
    const { tradeable, session } = isInstrumentTradeable(instrument);
    if (!tradeable) {
      const label = instrument.exchange || instrument.category || 'Market';
      const hours = session.opensAt ? ` Hours: ${session.opensAt}–${session.closesAt} ${session.tz || ''}`.trimEnd() + '.' : '';
      throw new AppError(
        `${label} is closed (${session.reason}).${hours}`,
        400,
        'MARKET_CLOSED'
      );
    }
  }

  // ─── Account-tier guards ────────────────────────────────────────────
  // 1. Leverage cap — STANDARD = 1:100, all others unlimited. When the
  //    tier returns null, no cap applies.
  // 2. Buy-close-only — IC tiers (STANDARD_IC / PRO_IC / FREE_IC) can
  //    open BUY only. SELL is permitted only as a close (reduceOnly or
  //    closeOnly) and only when an open LONG exists to reduce.
  const accountFeeService = require('../services/accountFeeService');
  const tierMaxLeverage = await accountFeeService.getAccountMaxLeverage(account);
  if (tierMaxLeverage != null && Number(req.body.leverage) > tierMaxLeverage) {
    throw new AppError(
      `Your account tier (${account.accountType}) caps leverage at 1:${tierMaxLeverage}.`,
      400,
      'LEVERAGE_OVER_TIER_CAP'
    );
  }
  if ((await accountFeeService.isBuyCloseOnly(account)) && side === 'SELL') {
    const isClose = req.body.closeOnly === true || req.body.reduceOnly === true;
    if (!isClose) {
      throw new AppError(
        `Your account tier (${account.accountType}) is buy-only. SELL is allowed only to close an existing long position.`,
        400,
        'SELL_NOT_ALLOWED_ON_IC_TIER'
      );
    }
    // Sanity check — a "close" SELL needs an actual LONG to reduce.
    const Position = require('../models/Position');
    const longOpen = await Position.findOne({
      accountId: account._id,
      symbol: instrument.symbol,
      positionSide: 'LONG',
      status: { $in: ['OPEN', 'CLOSING'] },
    }).lean();
    if (!longOpen) {
      throw new AppError(
        'No open long position on this symbol to close.',
        400,
        'NO_LONG_TO_CLOSE'
      );
    }
  }

  // ─── orderMode → engine type resolution ────────────────────────────
  // New unified path: frontend sends orderMode='MARKET' | 'LIMIT' (no STOP
  // tab in the UI). For LIMIT we look at the user's price relative to the
  // current ask (BUY) or bid (SELL) and decide whether the engine should
  // treat this as a LIMIT (better price) or STOP (breakout). Backward-
  // compat: if `type` is sent directly, we honor it — any internal API
  // user/admin tool that already uses LIMIT/STOP/MARKET keeps working.
  if (orderMode === 'LIMIT') {
    const { bid: curBid, ask: curAsk } = _currentBidAsk(instrument);
    const resolved = resolveLimitTabOrderType({
      side,
      limitPrice: price,
      currentBid: curBid,
      currentAsk: curAsk,
    });
    if (resolved === 'INVALID') {
      throw new AppError(
        'Limit price cannot be equal to current market price. Use Market order instead.',
        400,
        'LIMIT_INVALID'
      );
    }
    type = resolved; // 'LIMIT' or 'STOP'
    if (resolved === 'STOP') {
      // For STOP-tab equivalent: the user-entered price is the trigger.
      // Move it into stopPrice and clear price (engine treats this as
      // STOP-MARKET — fills at market on trigger).
      stopPrice = String(price);
      price = undefined;
    }
  } else if (orderMode === 'MARKET') {
    type = 'MARKET';
    price = undefined;
    stopPrice = undefined;
  }
  // else: caller sent `type` directly — keep it and validate below.

  if (!Object.values(ORDER_TYPE).includes(type)) throw new AppError('Invalid type', 400);
  if (type !== 'MARKET' && type !== 'STOP' && !price) {
    throw new AppError('Price required for non-market orders', 400);
  }
  if (type === 'STOP' && !stopPrice) {
    throw new AppError('Stop price required for stop orders', 400);
  }

  // Direction validation — same rules apply regardless of how we got here
  // (orderMode resolution OR direct `type` from a legacy caller). Skipped
  // when the resolution above already produced a STOP, because a "BUY at
  // a price above ask" is the LEGITIMATE BUY STOP case (breakout).
  if (type === ORDER_TYPE.LIMIT) {
    assertLimitSide(instrument, side, price);
  }

  // ─── Broker house rules ─────────────────────────────────────────────
  // Security under ban: refused here as well as in orderRouter, because a
  // pending LIMIT/STOP rests until it triggers and would otherwise be accepted
  // now and only fail later. Opening minutes: the broker's "pending orders are
  // not accepted in the first N minutes after the open" (Trading Rules).
  // Advance stop loss: "Advance Stop Loss orders are not permitted" — a STOP
  // that opens a position. Corporate action: the symbol is close-only from the
  // action's square-off time until its ex-date. `type` here is the resolved
  // one, so a pending BUY above the ask (a Buy Stop) is caught as well.
  //
  // Symbol disabled by the Manager, and no hedging (Trading Rules
  // blockHedging): judged on what this order will actually DO. This handler
  // never stores closeOnly / reduceOnly on the order, so the engine opens a
  // position on the order's side whatever the request's flags say (closing
  // goes through Close / Partial close, which mark the order) — the request
  // flags therefore exempt neither check. Without this a pending LIMIT/STOP
  // on a disabled symbol was accepted now and only refused when it triggered.
  // orderRouter refuses a disabled symbol again for the order itself, and the
  // trigger worker repeats the hedging check when a pending order fires.
  {
    const isReducing = req.body.closeOnly === true || req.body.reduceOnly === true;
    const tradingRules = require('../services/tradingRules.service');
    orderRouter.assertTradingEnabled(instrument, { closeOnly: false, reduceOnly: false });
    await tradingRules.assertNoHedge({ accountId: account._id, symbol: instrument.symbol, side });
    orderRouter.assertNotBanned(instrument, { closeOnly: isReducing });
    await tradingRules.assertPendingAllowedNow({ instrument, type, isReducing });
    await tradingRules.assertAdvanceStopAllowed({ type, isReducing });
    await tradingRules.assertNoCorporateActionSquareOff({ instrument, isReducing });
  }

  // Instrument override service — used for the leverage cap below. Volume is
  // bounded only by the min/max order size validated next (no fixed volume).
  const instrumentOverrideService = require('../services/instrumentOverrideService');

  // Validate min/max order size
  if (instrument.minOrderSize && lt(quantity, instrument.minOrderSize)) {
    throw new AppError(
      `Quantity ${quantity} below minimum order size ${instrument.minOrderSize} for ${instrument.symbol}`,
      400
    );
  }
  if (instrument.maxOrderSize && gt(quantity, instrument.maxOrderSize)) {
    throw new AppError(
      `Quantity ${quantity} exceeds max order size ${instrument.maxOrderSize} for ${instrument.symbol}`,
      400
    );
  }

  // Per-account total open-notional cap. Doc §4: admin can constrain how
  // much exposure a single account carries. Cheap sum over OPEN positions;
  // we project the new order's notional on top before comparing.
  if (account.maxPositionSize && gt(account.maxPositionSize, '0')) {
    const openPositions = await Position.find({
      accountId: account._id,
      status: POSITION_STATUS.OPEN,
    }).select('quantity entryPrice').lean();
    let openNotional = '0';
    for (const p of openPositions) {
      openNotional = add(openNotional, mul(p.quantity || '0', p.entryPrice || '0'));
    }
    const projected = mul(
      String(quantity),
      String(price || instrument.lastPrice || '0')
    );
    const totalAfter = add(openNotional, projected);
    if (gt(totalAfter, account.maxPositionSize)) {
      throw new AppError(
        `Total open notional ${totalAfter} would exceed account cap ${account.maxPositionSize}`,
        400,
        'MAX_POSITION_SIZE_EXCEEDED'
      );
    }
  }

  // Resolve leverage with the platform's priority-based rule:
  //   1. instrument.maxLeverage      — if set (>0), it's the FINAL value
  //                                    even when higher OR lower than what
  //                                    the account would allow
  //   2. account.leverage / plan     — used when the instrument hasn't
  //                                    set its own
  //   3. SYSTEM_DEFAULT_LEVERAGE     — final fallback (100)
  //
  // Practical effect: a crypto with maxLeverage=500 caps the trade at
  // 1:500 even if the user's plan is unlimited; an instrument left
  // un-set inherits the account's effective leverage.
  const SYSTEM_DEFAULT_LEVERAGE = 100;
  const instMax = Number(instrument.maxLeverage);
  const hasInstCap = Number.isFinite(instMax) && instMax > 0;

  // Effective cap from the priority chain.
  let effectiveCap;
  if (hasInstCap) {
    effectiveCap = instMax;
  } else if (Number.isFinite(Number(account.leverage)) && Number(account.leverage) > 0) {
    effectiveCap = Number(account.leverage);
  } else {
    effectiveCap = SYSTEM_DEFAULT_LEVERAGE;
  }

  // Scheduled instrument leverage override — during an active window the
  // override leverage becomes the cap for NEW positions (open positions are
  // never modified). Falls back to the chain above if there's no override.
  try {
    const lev = await instrumentOverrideService.getEffectiveLeverage(instrument);
    if (lev.isOverride && Number(lev.value) > 0) effectiveCap = Number(lev.value);
  } catch (_) { /* keep the default cap */ }

  let orderLeverage;
  if (leverage != null) {
    orderLeverage = Number(leverage);
    // Clamp (don't reject) to the resolved cap so the user can't request
    // more than the instrument allows. A request at the unlimited sentinel
    // when the instrument is capped just snaps down to the cap.
    if (orderLeverage > effectiveCap) orderLeverage = effectiveCap;
  } else {
    orderLeverage = effectiveCap;
  }
  if (!Number.isFinite(orderLeverage) || orderLeverage < 1) orderLeverage = 1;

  // ─── Options guards (Phase 3 — long-only MVP) ───────────────────────
  // Writing/selling an option to open needs SPAN margin (not modelled yet), so
  // only BUY (long CE/PE) opens are allowed; SELL is permitted only to close a
  // long. Premium is paid in full → leverage 1 (margin = premium × qty).
  if (instrument.segment === 'OPT') {
    const isClose = req.body.closeOnly === true || req.body.reduceOnly === true;
    if (side === 'SELL' && !isClose) {
      throw new AppError(
        'Option writing (sell-to-open) is not supported yet — needs SPAN margin. Buy calls/puts, or sell only to close a long.',
        400,
        'OPTION_WRITE_NOT_SUPPORTED'
      );
    }
    orderLeverage = 1;
  }

  // ─── Indian cash-equity product type (Delivery vs Intraday) ─────────
  // DELIVERY = full cash (leverage 1, STT 0.1% both legs). INTRADAY =
  // leveraged (default 5x, capped by the resolved cap) + STT 0.025% sell-only
  // + auto square-off at 15:15 IST (backgroundWorker). Only NSE/BSE cash
  // equity; every other segment/asset class is unaffected (NORMAL).
  let productType = 'NORMAL';
  if (instrument.segment === 'EQ' && (instrument.exchange === 'NSE' || instrument.exchange === 'BSE')) {
    productType = String(req.body.productType || 'DELIVERY').toUpperCase() === 'INTRADAY' ? 'INTRADAY' : 'DELIVERY';
    if (productType === 'INTRADAY') {
      const intradayCap = Number(process.env.INTRADAY_EQUITY_LEVERAGE) || 5;
      orderLeverage = Math.min(orderLeverage, intradayCap);
    } else {
      orderLeverage = 1; // delivery is full cash
    }
    if (!Number.isFinite(orderLeverage) || orderLeverage < 1) orderLeverage = 1;
  }

  // ─── F&O lot-size validation ────────────────────────────────────────
  // Futures/options trade only in whole lots — quantity must be a multiple of
  // the contract lot size (e.g. NIFTY 75/150, not 50).
  if (instrument.segment === 'FUT' || instrument.segment === 'OPT') {
    const lot = Number(instrument.lotSize) || 1;
    const qn = Number(quantity);
    if (lot > 1 && (!Number.isFinite(qn) || qn <= 0 || qn % lot !== 0)) {
      throw new AppError(
        `Quantity must be a multiple of the lot size (${lot}) for ${instrument.symbol}.`,
        400,
        'INVALID_LOT_SIZE'
      );
    }
  }

  // ─── Indian order-safety: tick size, circuit band, freeze qty ────────
  // Enforced only for exchange-bound Indian instruments and only where the
  // data exists (null/0 = not enforced). Tick + circuit apply to user-set
  // LIMIT/STOP prices (market orders fill at the live, in-band price).
  if (['NSE', 'BSE', 'NFO', 'BFO', 'MCX'].includes(instrument.exchange)) {
    const tick = Number(instrument.tickSize) || 0;
    const uc = Number(instrument.upperCircuit) || 0;
    const lc = Number(instrument.lowerCircuit) || 0;
    const fz = Number(instrument.freezeQty) || 0;
    const checkPx = (px, label) => {
      if (!(px > 0)) return;
      if (tick > 0) {
        const n = px / tick;
        if (Math.abs(n - Math.round(n)) > 1e-6) {
          throw new AppError(`${label} price must be in multiples of the tick size (${tick}) for ${instrument.symbol}.`, 400, 'INVALID_TICK_SIZE');
        }
      }
      if (uc > 0 && px > uc) throw new AppError(`${label} price ${px} is above today's upper circuit (${uc}) for ${instrument.symbol}.`, 400, 'PRICE_OUT_OF_BAND');
      if (lc > 0 && px < lc) throw new AppError(`${label} price ${px} is below today's lower circuit (${lc}) for ${instrument.symbol}.`, 400, 'PRICE_OUT_OF_BAND');
    };
    if (type === 'LIMIT' && price) checkPx(Number(price), 'Limit');
    if (stopPrice) checkPx(Number(stopPrice), 'Stop');
    if (fz > 0 && Number(quantity) > fz) {
      throw new AppError(`Quantity ${quantity} exceeds the max per-order freeze quantity (${fz}) for ${instrument.symbol}.`, 400, 'QTY_EXCEEDS_FREEZE');
    }
  }

  // Margin lock: compute how much new exposure this order opens (closing-leg
  // is netted out against existing position), and lock that from free balance.
  // STOP orders also lock at placement so the user can't double-spend the
  // funds while the stop sits pending — released on cancel.
  const { marginAmount, openQty } = await _computeMarginToLock({
    instrument,
    side,
    type,
    qty: String(quantity),
    price,
    stopPrice,
    leverage: orderLeverage,
    account,
    symbol: instrument.symbol,
  });

  // Free-margin gate — on EQUITY, not on realised balance.
  //
  // walletService.lockMargin below only checks `balance - locked`, which is the
  // FIXED balance: it does not see open floating P&L at all. So an account with
  // $300 realised and -$1,000 floating still looked fundable and happily took
  // new orders while it was already past stop-out. Free margin is
  // equity - usedMargin, and that is what has to cover new exposure.
  //
  // Only opening exposure is gated (marginAmount is already net of the closing
  // leg): a user must always be able to REDUCE risk, whatever their equity.
  if (gt(marginAmount, '0')) {
    // The engine moves money only through the base-currency wallet, but a
    // deposit can land in another currency. Sweep just enough across BEFORE
    // measuring, so an account that genuinely holds the funds isn't refused
    // for having them in the wrong wallet. A no-op when the base wallet
    // already covers it.
    await walletService.ensureBaseFunds({
      userId: req.userId,
      accountId,
      baseCurrency: account.baseCurrency || 'USD',
      amount: marginAmount,
      referenceType: 'account',
      referenceId: accountId,
      note: `Funding ${side} ${openQty} ${instrument.symbol}`,
    });

    const riskService = require('../services/riskService');
    const m = await riskService.calculateAccountMetrics(req.userId, accountId, account.baseCurrency || 'USD');
    if (lt(m.freeMargin, marginAmount)) {
      // Money to 2 decimals (the raw figures carry ~30 digits) and short: the
      // app shows a server message only up to 180 characters. The terms'
      // wording — funds are added by the client's Manager. The full figures
      // travel in `details` for any screen that wants them.
      const Decimal = require('decimal.js');
      const ccy = account.baseCurrency || 'USD';
      const money = (v, rm) => new Decimal(v || 0).toFixed(2, rm);
      const need = money(marginAmount, Decimal.ROUND_UP);
      const avail = money(m.freeMargin, Decimal.ROUND_DOWN);
      throw new AppError(
        `Insufficient free margin: this order needs ${need} ${ccy}, available ${avail} ${ccy}. `
        + 'Please contact your Manager to add funds.',
        400,
        'INSUFFICIENT_FREE_MARGIN',
        {
          required: need, available: avail, currency: ccy,
          equity: money(m.equity), usedMargin: money(m.usedMargin),
        },
      );
    }
  }

  // Routing is decided AFTER the order doc exists (in orderRouter.routeOrder)
  // because the router needs an Order doc to stamp executionSource onto.
  // Order is created with default routing/executionSource which the router
  // overwrites before submitting to the engine/LP.
  // Hedge mode — opening orders are explicitly tagged with their target
  // positionSide so the matching engine routes the fill to the correct
  // (LONG/SHORT) bucket. BUY opens/adds to LONG, SELL opens/adds to SHORT.
  // Legacy callers that don't send positionSide get this default; explicit
  // close orders (closePosition controller) override with the source
  // position's side so SELL-close-of-LONG hits LONG, not SHORT.
  const orderPositionSide = side === 'BUY' ? 'LONG' : 'SHORT';

  const order = await Order.create({
    userId: req.userId,
    accountId,
    instrumentId: instrument._id,
    symbol: instrument.symbol,
    side,
    positionSide: orderPositionSide,
    type,
    quantity: String(quantity),
    price: price ? String(price) : undefined,
    stopPrice: stopPrice ? String(stopPrice) : undefined,
    stopLoss: stopLoss ? String(stopLoss) : undefined,
    takeProfit: takeProfit ? String(takeProfit) : undefined,
    leverage: orderLeverage,
    productType,
    status: ORDER_STATUS.PENDING,
    idempotencyKey,
    ..._orderOrigin(req),
    // Where the client placed it from — Trading Rules → Same IP / device
    // lists accounts trading from one network or one device. Not recorded for
    // desk orders: that request comes from the dealer, not the client.
    ...(req.desk ? {} : {
      clientIp: req.ip || null,
      deviceId: req.headers['x-device-id'] ? String(req.headers['x-device-id']).slice(0, 80) : null,
    }),
    // Persisted on order so cancel/reject can release the exact amount
    // even if position state changes in between.
    lockedMargin: marginAmount,
  });

  if (gt(marginAmount, '0')) {
    try {
      await walletService.lockMargin({
        userId: req.userId,
        accountId,
        currency: account.baseCurrency || 'USD',
        amount: marginAmount,
        orderId: order._id,
        note: `Margin for ${side} ${openQty} ${instrument.symbol}`,
      });
    } catch (e) {
      // Roll back the order we just created so we don't leave a dangling pending
      order.status = ORDER_STATUS.REJECTED;
      order.rejectionReason = e.message;
      await order.save();
      throw e;
    }
  }

  // STOP and LIMIT orders rest as PENDING until the price-monitor worker
  // triggers them. Pre-fix LIMITs went straight to the engine, which has
  // a B-book / external fallback that fills at market price regardless of
  // the limit constraint — that's how a BUY LIMIT placed below market was
  // ending up filled immediately. Now LIMITs only execute when the worker
  // sees the market cross the limit price (ask <= BUY limit, bid >= SELL
  // limit) and submits the order to the engine.
  if (type === ORDER_TYPE.STOP || type === ORDER_TYPE.LIMIT) {
    return sendSuccess(res, order, 201);
  }

  // Route via the new per-account router. It picks INTERNAL vs LP based
  // on account.bookType (+ riskEngine for HYBRID), stamps executionSource
  // on the order, and dispatches to the appropriate execution service.
  const { settledOrder, executionSource } = await orderRouter.routeOrder({
    order,
    userId: req.userId,
  });

  // ── Copy-trading fan-out ────────────────────────────────────────────
  // If the user has public followers, fire mirror orders on each.
  // Best-effort: a failure here must NOT block the parent's order
  // response. Skipped for closeOnly/reduceOnly so we don't mirror
  // close orders (the close path has its own hook).
  if (settledOrder && !order.closeOnly && !order.reduceOnly) {
    setImmediate(async () => {
      try {
        // Resolve the resulting OPEN position created by this order.
        const pos = await Position.findOne({
          userId: req.userId,
          accountId: order.accountId,
          symbol: order.symbol,
          status: POSITION_STATUS.OPEN,
        }).sort({ createdAt: -1 }).lean();
        if (pos) {
          const copyService = require('../services/copyTradingService');
          await copyService.onMasterOrderFilled({ order: settledOrder.toObject?.() || settledOrder, position: pos });
        }
      } catch (e) {
        console.error('[copyTrading] fan-out (open) failed:', e.message);
      }
    });
  }

  // Update candles for any trades that just executed
  // (in MVP we look up trades created after order creation)
  const recentTrades = await Trade.find({
    symbol: order.symbol,
    $or: [{ buyOrderId: order._id }, { sellOrderId: order._id }],
  }).lean();
  for (const t of recentTrades) {
    await updateCandlesForTrade({
      symbol: t.symbol,
      price: t.price,
      quantity: t.quantity,
      ts: t.executedAt.getTime(),
    });
  }

  // executionSource on the response so the UI can show "Filled via LP"
  // / "Filled internally" if it wants. The order doc itself also carries it.
  sendSuccess(res, { ...settledOrder.toObject?.() || settledOrder, executionSource }, 201);
});

const cancelOrder = asyncHandler(async (req, res) => {
  const order = await Order.findOne({ _id: req.params.id, userId: req.userId });
  if (!order) throw new AppError('Order not found', 404);
  _assertAlgoAccount(req, order.accountId);

  // Same rule as modifyOrder, and for the same reason: orderRouter.routeCancel
  // only knows the internal book and the LP, so a broker order cancelled here
  // would be marked CANCELLED on our mirror while the REAL order keeps working
  // at the broker and can still fill. A refusal the user can act on beats a
  // success they can't trust — the working cancel is
  // DELETE /api/broker/orders/:clientOrderId, against the broker's own record.
  if (order.broker) {
    throw new AppError(
      `This order is working at ${order.broker} and cannot be cancelled from the platform — the cancel would never reach your broker. Cancel it from the Broker Terminal.`,
      400,
      'BROKER_ORDER_NOT_CANCELLABLE'
    );
  }

  if (![ORDER_STATUS.PENDING, ORDER_STATUS.PARTIALLY_FILLED].includes(order.status)) {
    throw new AppError('Order cannot be cancelled', 400);
  }
  // Route the cancel — for A-book orders this also cancels on the LP so
  // the upstream venue doesn't fill an order the user thinks is dead.
  await orderRouter.routeCancel({ order });

  // Release the unfilled portion's margin. Filled portion's margin stays
  // locked because it's now backing the resulting position (released on
  // position close via settleTradeClose).
  if (gt(order.lockedMargin || '0', '0')) {
    // Floor remaining at 0 — under decimal-noise edge cases filledQuantity
    // can drift slightly above quantity, which would yield a negative
    // releaseAmt and unwind margin in the wrong direction.
    const rawRemaining = sub(order.quantity, order.filledQuantity || '0');
    const remaining = gt(rawRemaining, '0') ? rawRemaining : '0';
    if (gt(remaining, '0')) {
      const releaseAmt = div(mul(order.lockedMargin, remaining), order.quantity);
      const account = await TradingAccount.findById(order.accountId);
      await walletService.releaseMargin({
        userId: order.userId,
        accountId: order.accountId,
        currency: account?.baseCurrency || 'USD',
        amount: releaseAmt,
        orderId: order._id,
        note: `Cancel: released ${releaseAmt} for unfilled ${remaining}`,
      });
    }
  }

  sendSuccess(res, order);
});

const listOpen = asyncHandler(async (req, res) => {
  // Optional per-account scope (?accountId=<id>) — see listPositions. Lets the
  // Trade page show only the selected account's pending orders on switch.
  const openFilter = {
    userId: req.userId,
    status: { $in: [ORDER_STATUS.PENDING, ORDER_STATUS.PARTIALLY_FILLED] },
  };
  if (req.query.accountId) openFilter.accountId = req.query.accountId;
  const orders = await Order.find(openFilter)
    .sort({ createdAt: -1 })
    .lean();
  if (!orders.length) return sendSuccess(res, []);

  // A pending order carries no fee yet — it's only charged when it fills into a
  // Position and that position closes. Surface an ESTIMATE (account fee model at
  // the order price, pnl=0) + the fee category so the UI shows it under the
  // right column. Display estimate only; no stored value/calculation changes.
  const accountFeeService = require('../services/accountFeeService');
  const acctIds = [...new Set(orders.map((o) => String(o.accountId)).filter(Boolean))];
  const symbols = [...new Set(orders.map((o) => o.symbol).filter(Boolean))];
  const [accts, insts] = await Promise.all([
    acctIds.length ? TradingAccount.find({ _id: { $in: acctIds } }).select('accountType').lean() : [],
    symbols.length ? Instrument.find({ symbol: { $in: symbols } }).select('symbol commissionOverrides commissionType commissionPercent commissionPerTrade').lean() : [],
  ]);
  const accMap = new Map(accts.map((a) => [String(a._id), a]));
  const iMap = new Map(insts.map((i) => [i.symbol, i]));

  // Broker (A-book) rows are LISTED, not hidden: brokerExecution stamps
  // accountId for ownership, so they already arrive through the filter above —
  // and they should. A broker LIMIT is live, working exposure at the user's own
  // broker, and dropping it from the screen it was placed on invites a second
  // one. What they must not do is pass for internal orders. `isBroker` is the
  // marker unifiedPortfolio._toUnifiedPosition puts on a broker position and the
  // clients already branch on for pending orders: badge the row, and stop
  // offering Cancel — which DELETE /api/trading/orders/:id refuses anyway
  // (BROKER_ORDER_NOT_CANCELLABLE), because that cancel never reaches the broker.
  //
  // The fee estimate is skipped for them on purpose: it prices the PLATFORM fee
  // model, while a broker order is charged the broker's own brokerage, which
  // nothing here models. Left absent the UI shows an em-dash; invented, it would
  // show a number that is wrong about real money.
  for (const o of orders) {
    if (o.broker) { o.isBroker = true; continue; }
    const acct = accMap.get(String(o.accountId));
    const inst = iMap.get(o.symbol);
    const px = o.price != null ? Number(o.price) : (o.stopPrice != null ? Number(o.stopPrice) : null);
    let est = 0;
    try {
      if (inst && acct && px != null && Number(o.quantity) > 0) {
        est = Number(await accountFeeService.computeCloseFee({
          account: { accountType: acct.accountType },
          instrument: inst,
          closeQty: Number(o.quantity),
          closePrice: px,
          closePnl: 0,
        })) || 0;
      }
    } catch (_) { est = 0; }
    let cat = 'COMMISSION';
    try { if (inst) cat = await accountFeeService.resolveFeeCategory({ account: { accountType: acct?.accountType }, instrument: inst }); } catch (_) { cat = 'COMMISSION'; }
    o.commission = Math.round((est + Number.EPSILON) * 100) / 100;
    o.feeCategory = cat;
    o.commissionEstimated = true;
  }
  await attachCopyMaster(orders, 'followerOrderId');
  sendSuccess(res, orders);
});

const listHistory = asyncHandler(async (req, res) => {
  const baseFilter = {
    userId: req.userId,
    status: { $in: [ORDER_STATUS.FILLED, ORDER_STATUS.CANCELLED, ORDER_STATUS.REJECTED] },
    deletedAt: null, // a trade the desk deleted is gone from the client's history
  };
  // Optional per-account scope (?accountId=<id>) — see listPositions.
  if (req.query.accountId) baseFilter.accountId = req.query.accountId;
  // ?onlyBroker=true → just the broker (A-book) orders. Broker orders never
  // become internal Positions, so this is how the unified order-history view
  // surfaces them alongside closed internal positions.
  if (String(req.query.onlyBroker) === 'true') baseFilter.broker = { $ne: null };
  if (req.query.symbol) baseFilter.symbol = String(req.query.symbol).toUpperCase();
  if (req.query.side === 'BUY' || req.query.side === 'SELL') baseFilter.side = req.query.side;
  // Optional date range on createdAt. Uses the shared helper so a bare
  // YYYY-MM-DD `to` covers the WHOLE day and From==To (e.g. the "Today"
  // preset, which sends from===to) returns that day's orders — a naive
  // `new Date(to)` would snap both bounds to UTC midnight and match nothing.
  applyDateRange(baseFilter, 'createdAt', req.query.from, req.query.to);
  // Suspended accounts only show the last 3 months of history (plan rule).
  // Non-suspended accounts keep full history.
  const filter = await applySuspendedHistoryClip(req.userId, baseFilter, 'createdAt');
  const orders = await Order.find(filter).sort({ createdAt: -1 }).limit(200).lean();
  await attachCopyMaster(orders, 'followerOrderId');
  sendSuccess(res, orders);
});

/**
 * Trade history: closed positions for the authenticated user.
 *
 * Query params (all optional):
 *   accountId   - filter to a single account
 *   symbol      - filter to a single instrument symbol
 *   side        - 'BUY' | 'SELL'
 *   from / to   - ISO date range on closedAt
 *   page, limit - pagination (1-based; defaults: 1 / 30)
 *
 * Response includes a `summary` block computed across the FILTERED set
 * (not just the current page) so the footer cards can show TOTAL TRADES,
 * TOTAL LOT, WINS, LOSSES and NET P/L. The summary is intentionally cheap
 * — a single Mongo aggregation, no per-doc work.
 */
// Tag each position/trade row with its DISPLAY fee category ('COMMISSION' |
// 'CHARGES'), derived from the account's fee type (+ instrument override). The
// UI uses this so a trade's single fee shows under exactly one column. This is
// display metadata only — no stored value or calculation changes.
async function attachFeeCategory(rows) {
  if (!rows || !rows.length) return rows;
  const acctIds = [...new Set(rows.map((r) => String(r.accountId)).filter(Boolean))];
  const instIds = [...new Set(rows.map((r) => String(r.instrumentId)).filter(Boolean))];
  const [accts, insts] = await Promise.all([
    acctIds.length ? TradingAccount.find({ _id: { $in: acctIds } }).select('accountType').lean() : [],
    instIds.length ? Instrument.find({ _id: { $in: instIds } }).select('commissionOverrides commissionType commissionPercent commissionPerTrade').lean() : [],
  ]);
  const accMap = new Map(accts.map((a) => [String(a._id), a]));
  const instMap = new Map(insts.map((i) => [String(i._id), i]));
  const accountFeeService = require('../services/accountFeeService');
  const cache = new Map(); // (accountType|instrumentId) → category
  for (const r of rows) {
    const acct = accMap.get(String(r.accountId));
    const inst = instMap.get(String(r.instrumentId));
    const key = `${acct?.accountType || ''}|${String(r.instrumentId)}`;
    let cat = cache.get(key);
    if (cat === undefined) {
      try { cat = await accountFeeService.resolveFeeCategory({ account: acct, instrument: inst }); }
      catch (_) { cat = 'COMMISSION'; }
      cache.set(key, cat);
    }
    r.feeCategory = cat;
  }
  return rows;
}

// Tag rows that originated from copy-trading with the master's display name so
// the Trade page can show a "COPY" badge. `followerField` is the CopyTrade key
// that points at the row's _id — 'followerPositionId' for positions,
// 'followerOrderId' for orders. Display metadata only; no stored values change.
async function attachCopyMaster(rows, followerField) {
  if (!rows || !rows.length) return rows;
  const CopyTrade = require('../models/CopyTrade');
  const CopyBox   = require('../models/CopyBox');
  const ids = rows.map((r) => r._id).filter(Boolean);
  const links = await CopyTrade.find({ [followerField]: { $in: ids } })
    .select(`${followerField} masterAccountId`).lean();
  if (!links.length) return rows;
  const masterByRow = new Map(links.map((l) => [String(l[followerField]), String(l.masterAccountId)]));
  const acctIds = [...new Set(links.map((l) => String(l.masterAccountId)).filter(Boolean))];
  const boxes = acctIds.length
    ? await CopyBox.find({ accountId: { $in: acctIds } }).select('accountId displayName').lean() : [];
  const nameByAcct = new Map(boxes.map((b) => [String(b.accountId), b.displayName]));
  for (const r of rows) {
    const macc = masterByRow.get(String(r._id));
    if (macc) { r.isCopy = true; r.copyMaster = nameByAcct.get(macc) || 'Copy trade'; }
  }
  return rows;
}

const positionHistory = asyncHandler(async (req, res) => {
  const {
    accountId,
    accountIds, // optional CSV — used when the FE picks "All" with a TYPE filter
    symbol,
    side,
    closeReason, // optional — filter by how the trade closed (its terminal status)
    from,
    to,
    page: pageRaw = '1',
    limit: limitRaw = '30',
  } = req.query;

  const baseFilter = { userId: req.userId, status: POSITION_STATUS.CLOSED, deletedAt: null };
  if (accountId) {
    baseFilter.accountId = accountId;
  } else if (accountIds) {
    // CSV list — restricts the rollup to a specific set of accounts
    // (e.g. all REAL accounts the user owns). The userId guard above
    // already ensures the caller can't query someone else's accounts.
    const ids = String(accountIds).split(',').map((s) => s.trim()).filter(Boolean);
    if (ids.length) baseFilter.accountId = { $in: ids };
  }
  if (symbol) baseFilter.symbol = String(symbol).toUpperCase();
  if (side && (side === 'BUY' || side === 'SELL')) baseFilter.side = side;
  // Status = how the trade closed (its close reason). Whitelisted so a bad
  // value can't inject an arbitrary field query.
  const VALID_CLOSE_REASONS = ['MANUAL', 'ADMIN', 'TAKE_PROFIT', 'STOP_LOSS', 'TRAILING_STOP', 'STOP_OUT', 'MARGIN_STOPOUT', 'NEGATIVE_BALANCE', 'INSTRUMENT_DISABLED_FORCE_CLOSE', 'EXPIRY', 'INTRADAY_SQUAREOFF', 'MAX_HOLDING_PERIOD', 'CORPORATE_ACTION'];
  if (closeReason && VALID_CLOSE_REASONS.includes(String(closeReason).toUpperCase())) {
    baseFilter.closeReason = String(closeReason).toUpperCase();
  }
  // Inclusive of the whole `to` day (fixes From==To returning nothing).
  applyDateRange(baseFilter, 'closedAt', from, to);
  // Plan-suspended accounts: clip history to last 3 months.
  const filter = await applySuspendedHistoryClip(req.userId, baseFilter, 'closedAt');

  const page = Math.max(1, parseInt(pageRaw, 10) || 1);
  const limit = Math.min(200, Math.max(1, parseInt(limitRaw, 10) || 30));
  const skip = (page - 1) * limit;

  const [items, total] = await Promise.all([
    Position.find(filter).sort({ closedAt: -1 }).skip(skip).limit(limit).lean(),
    Position.countDocuments(filter),
  ]);
  await attachFeeCategory(items);
  await attachCopyMaster(items, 'followerPositionId');

  // Aggregate summary across the filtered set (not just this page).
  // We keep numbers as JS Number here — cumulative trade counts and lot sums
  // don't need the Decimal precision that individual orders do.
  const aggResult = await Position.aggregate([
    { $match: filter },
    {
      $group: {
        _id: null,
        totalTrades: { $sum: 1 },
        totalLot: { $sum: { $toDouble: '$quantity' } },
        netPnl: { $sum: { $toDouble: '$realizedPnl' } },
        wins: { $sum: { $cond: [{ $gt: [{ $toDouble: '$realizedPnl' }, 0] }, 1, 0] } },
        losses: { $sum: { $cond: [{ $lt: [{ $toDouble: '$realizedPnl' }, 0] }, 1, 0] } },
      },
    },
  ]);
  const summary = aggResult[0] || { totalTrades: 0, totalLot: 0, netPnl: 0, wins: 0, losses: 0 };
  delete summary._id;

  await _markDeskPositions(items);
  sendSuccess(res, {
    items,
    summary,
    pagination: { page, limit, total, pages: Math.ceil(total / limit) },
  });
});

// POSITIONS
const listPositions = asyncHandler(async (req, res) => {
  // Optional per-account scope: the Trade page passes ?accountId=<id> so
  // switching accounts shows ONLY that account's open positions. Omitting it
  // keeps the legacy user-wide behaviour. The userId clause still guarantees
  // a user can never read another user's rows via a foreign accountId.
  const posFilter = { userId: req.userId, status: POSITION_STATUS.OPEN };
  if (req.query.accountId) posFilter.accountId = req.query.accountId;
  const positions = await Position.find(posFilter).lean();

  // Enrich INTERNAL positions (mark price + unrealized PnL). Only runs when
  // there are internal rows — a broker-only user has none here.
  if (positions.length) {
    // Batch-fetch all unique instruments at once (avoids N+1 queries)
    const uniqueInstrumentIds = [...new Set(positions.map((p) => String(p.instrumentId)))];
    const instruments = await Instrument.find({ _id: { $in: uniqueInstrumentIds } })
      .select('_id lastPrice')
      .lean();
    const instrumentMap = new Map(instruments.map((i) => [String(i._id), i]));

    for (const p of positions) {
      const inst = instrumentMap.get(String(p.instrumentId));
      p.markPrice = inst?.lastPrice || p.entryPrice;
      p.unrealizedPnl =
        p.side === 'BUY'
          ? mul(sub(p.markPrice, p.entryPrice), p.quantity)
          : mul(sub(p.entryPrice, p.markPrice), p.quantity);
    }
    await attachFeeCategory(positions);
    await attachCopyMaster(positions, 'followerPositionId');
  }

  // ── Unified view: BROKER (A-book) positions — OPT-IN ────────────────
  // A broker position belongs to the USER's broker account, not to any internal
  // trading account, so it has no accountId and no account filter can reach it.
  // That is why it is the CALLER who asks for it (?includeBroker=true): these
  // rows were briefly appended to every response, which pushed them into
  // clients that know nothing about them — the React Native app computes P&L
  // with internal-position maths and renders a Close button that means
  // something quite different there. Absent (the default) is the old,
  // broker-free list, so every existing client is unchanged.
  //
  // Two further exclusions, both consequences of that missing accountId:
  //   - module off (BROKER_MODULE_ENABLED=false) means no broker traffic at
  //     all, reads included;
  //   - a DEMO/VIRTUAL account is play money. A real broker position listed
  //     among its rows hands the user a Close button that flattens a REAL one
  //     — unless the caller says it treats the broker account as independent
  //     of the platform account (`includeBroker=any`, the mobile app). Such a
  //     client places broker orders from any account and badges every broker
  //     row, so withholding them there would hide a real position the trader
  //     just opened. `true` keeps the demo exclusion for the web terminal.
  //
  // Broker-sourced, never mixed with the internal wallet. Best-effort: a
  // non-broker user or a transient broker error yields an empty slice, so the
  // internal view is completely unaffected.
  // "Placed by: Desk" on trades a desk order opened or added to.
  await _markDeskPositions(positions);

  let brokerPositions = [];
  const includeBroker = String(req.query.includeBroker || '').toLowerCase();
  const brokerOnAnyAccount = includeBroker === 'any';
  const wantsBroker = brokerOnAnyAccount || ['true', '1', 'yes'].includes(includeBroker);
  if (wantsBroker && _brokerModuleEnabled()) {
    let demoScoped = false;
    if (req.query.accountId && !brokerOnAnyAccount) {
      const scopeAccount = await TradingAccount.findOne({ _id: req.query.accountId, userId: req.userId })
        .select('accountType')
        .lean();
      // Unknown or foreign account → fail closed rather than leak a real row.
      demoScoped = !scopeAccount || _isDemoAccount(scopeAccount);
    }
    // Same gate the place/close legs apply. Omitted rather than refused: this
    // response is mostly internal positions and a user whose Broker Terminal
    // was switched off should still see them. Silently including the rows
    // would also hand them a Close button for an account ops has revoked.
    if (!demoScoped && !(await _hasBrokerAccess(req))) demoScoped = true;
    if (!demoScoped) {
      try {
        brokerPositions = await require('../services/unifiedPortfolio.service').brokerPositions(req.userId);
      } catch (_) { /* internal positions still return */ }
    }
  }

  sendSuccess(res, [...positions, ...brokerPositions]);
});

const closePosition = asyncHandler(async (req, res) => {
  // ─── Broker (A-book) position close ─────────────────────────────────
  // Broker positions carry a synthetic id `broker:CODE:EXCHANGE:SYMBOL` (see
  // unifiedPortfolio.service). Closing one happens AT THE BROKER — no internal
  // wallet, no Position row.
  //
  // This used to call brokerExecution.squareOffPosition, which closes by
  // sending the OPPOSITE MARKET order. A MetaApi account runs
  // ACCOUNT_MARGIN_MODE_RETAIL_HEDGING, where that nets nothing off: it opens a
  // SECOND position beside the first, so the trader who pressed Close ends up
  // doubly exposed and doubly margined while the screen still shows something
  // open. brokerOrder.service.closePosition closes the position BY ITS OWN ID
  // (CAPABILITY.CLOSE_POSITION) and falls back to the opposite order only on
  // netting venues — Indian exchanges, crypto spot — where a position has no id
  // and the opposite order genuinely IS the close. It also re-reads the
  // broker's live positions first, so side and quantity come from the broker
  // and not from whatever the screen happened to be showing.
  if (_isBrokerPositionId(req.params.id)) {
    _assertBrokerModuleEnabled(
      "this position cannot be closed from here — close it from your broker's own terminal"
    );
    // Closing squares off REAL money at the user's own broker, so it is gated
    // exactly like placing. Refused, not ignored: a Close that quietly did
    // nothing is worse than one that says why, and the position can always be
    // closed from the broker's own terminal.
    if (!(await _hasBrokerAccess(req))) {
      throw new AppError(BROKER_ACCESS_DENIED_MSG, 403, 'BROKER_ACCESS_DENIED');
    }
    const { broker, exchange, symbol } = _parseBrokerPositionId(req.params.id);
    const brokerOrderService = require('../services/broker/brokerOrder.service');
    // `|| {}` so an empty ack (an idempotent replay row whose stored ack is
    // null) degrades to a thin 202 instead of a TypeError. A failed close
    // throws a BrokerError and never reaches here.
    const ack = (await brokerOrderService.closePosition(
      {
        userId: String(req.userId),
        requestId: req.id || null,
        actor: 'USER',
      },
      {
        broker,
        symbol,
        exchange,
        // Optional: the position DTO carries the broker's own `securityId`, and
        // a hedging account can hold several positions on one symbol — the
        // synthetic id cannot tell them apart. When a client sends the id, that
        // exact leg is closed instead of the first match on the symbol.
        positionId: req.body && req.body.positionId ? String(req.body.positionId) : undefined,
        // Which PRODUCT leg. On an Indian broker `securityId` is the instrument
        // token, identical on the MIS and the CNC row of one symbol, so the id
        // above does not separate them — an intraday close would square off a
        // delivery holding. MT sends nothing here and is unaffected.
        product: req.body && (req.body.productType || req.body.product)
          ? String(req.body.productType || req.body.product)
          : undefined,
      }
    )) || {};

    // Same envelope the client already handles (202, order-shaped body): the
    // safe path answers with the broker's ack, not an Order document, so it is
    // mapped here rather than changing the client. No unified Order row is
    // written for it — the close is recorded by the broker module (audit trail,
    // OrderSync on the netting path) and by the broker's own book, and
    // inventing a row here would mean either stamping it with an arbitrary
    // accountId or filing a PENDING order the internal workers would act on.
    return sendSuccess(res, {
      positionId: req.params.id,
      symbol: ack.symbol || symbol,
      broker: ack.broker || broker,
      brokerOrderId: ack.orderId || null,
      clientOrderId: ack.clientOrderId || null,
      quantity: ack.closedQty != null ? String(ack.closedQty) : undefined,
      status: _brokerStatusToInternal(ack.status),
      brokerStatus: ack.status || null,
      message: ack.message || null,
      executionMode: EXECUTION_MODE.A_BOOK,
      routing: ROUTING.EXTERNAL,
      closeOnly: true,
      isBroker: true,
    }, 202);
  }

  // Atomic claim: only the request that flips OPEN → CLOSING proceeds.
  // A second concurrent click (or the worker firing SL/TP at the same
  // instant) sees position=null and gets a clean "already settling" 409
  // — much better than racing to create two closing orders that would
  // each try to settle and double-credit (which the wallet ledger's
  // dedupeKey would still block, but at the cost of an extra round-trip).
  // An Algorooms token may claim only its own account's position; a foreign
  // one simply fails the claim and is refused below (ALGO_ACCOUNT_MISMATCH).
  const position = await Position.findOneAndUpdate(
    {
      _id: req.params.id,
      userId: req.userId,
      status: POSITION_STATUS.OPEN,
      settled: { $ne: true },
      ...(req.algo ? { accountId: req.algo.accountId } : {}),
    },
    { $set: { status: POSITION_STATUS.CLOSING, closeReason: 'MANUAL' } },
    { new: true }
  );
  if (!position) {
    // Differentiate "doesn't exist" from "currently settling" so the UI
    // can show the right message instead of a generic 404.
    const existing = await Position.findOne({ _id: req.params.id, userId: req.userId }).lean();
    if (existing) _assertAlgoAccount(req, existing.accountId);
    if (!existing) throw new AppError('Position not found', 404);
    if (existing.status === POSITION_STATUS.CLOSING) {
      throw new AppError('Position is already settling', 409, 'ALREADY_SETTLING');
    }
    if (existing.status === POSITION_STATUS.CLOSED) {
      throw new AppError('Position is already closed', 409, 'ALREADY_CLOSED');
    }
    throw new AppError('Position not found', 404);
  }

  // Place opposite-side market order. Route via orderRouter so the close
  // fills through whichever execution path (B/A/LP) the account is
  // configured for. closeOnly caps qty at remaining position size.
  //
  // Hedge mode: positionSide is inherited from the source position so the
  // engine knows which bucket to reduce. A SELL close-order against a LONG
  // position is stamped positionSide=LONG so the engine doesn't accidentally
  // hit the user's SHORT position on the same symbol.
  const oppositeSide = position.side === 'BUY' ? 'SELL' : 'BUY';
  const sourcePositionSide = position.positionSide || (position.side === 'BUY' ? 'LONG' : 'SHORT');
  const order = await Order.create({
    userId: req.userId,
    accountId: position.accountId,
    instrumentId: position.instrumentId,
    symbol: position.symbol,
    side: oppositeSide,
    positionSide: sourcePositionSide,
    type: ORDER_TYPE.MARKET,
    quantity: position.quantity,
    leverage: position.leverage,
    status: ORDER_STATUS.PENDING,
    ..._orderOrigin(req),
    closeOnly: true,
    reduceOnly: true,
  });

  // Router throws → roll CLOSING back to OPEN so the user can retry.
  // Engine settle path is idempotent (dedupeKey) so re-submit is safe.
  let result;
  try {
    const routed = await orderRouter.routeOrder({ order, userId: req.userId });
    result = routed.settledOrder;
  } catch (engineErr) {
    await Position.updateOne(
      { _id: position._id, status: POSITION_STATUS.CLOSING, settled: { $ne: true } },
      { $set: { status: POSITION_STATUS.OPEN } }
    );
    throw engineErr;
  }

  // Re-fetch the now-closed position + the wallet so the client can update
  // immediately, without waiting for the WS event → refetch round-trip.
  // (We still emit the WS event for other open tabs / the dashboard.)
  const closedPosition = await Position.findById(position._id).lean();

  // Defense against stuck state: if the engine returned without closing
  // (e.g. order REJECTED for missing reference price), revert CLOSING →
  // OPEN so the user can retry. Without this the position would sit in
  // CLOSING forever and every retry would 409.
  if (closedPosition && closedPosition.status === POSITION_STATUS.CLOSING && !closedPosition.settled) {
    await Position.updateOne(
      { _id: position._id, status: POSITION_STATUS.CLOSING, settled: { $ne: true } },
      { $set: { status: POSITION_STATUS.OPEN } }
    );
    throw new AppError(
      result?.rejectionReason || 'Close order did not fill — please retry',
      400,
      'CLOSE_FAILED'
    );
  }
  const account = await TradingAccount.findById(position.accountId).lean();
  const currency = account?.baseCurrency || 'INR';
  const wallet = await require('../models/Wallet').Wallet.findOne({
    userId: req.userId,
    accountId: position.accountId,
    currency,
  }).lean();

  // Backstop broadcast — every settle path inside MatchingEngine already
  // notifies, but doing it here too guarantees frontends refresh even if a
  // future routing path forgets to.
  try {
    const broadcaster = require('../websocket/server');
    broadcaster.notifyUser(String(req.userId), 'wallet', {
      reason: 'POSITION_SETTLEMENT',
      positionId: String(position._id),
      realizedPnl: closedPosition?.realizedPnl,
      balance: wallet?.balance,
    });
    broadcaster.notifyUser(String(req.userId), 'positions', {
      reason: 'POSITION_CLOSED',
      positionId: String(position._id),
    });
  } catch (e) {
    // WS broadcast is best-effort — never fail the close because of it.
    console.warn('[closePosition] broadcast failed:', e.message);
  }

  // ── Copy-trading: close every mirrored follower position ──────────
  setImmediate(async () => {
    try {
      const copyService = require('../services/copyTradingService');
      await copyService.onMasterPositionClosed({
        position: closedPosition || position,
        realizedPnl: closedPosition?.realizedPnl,
      });
    } catch (err) {
      console.error('[copyTrading] fan-out (close) failed:', err.message);
    }
  });

  sendSuccess(res, {
    order: result,
    position: closedPosition,
    wallet: wallet
      ? {
          balance: wallet.balance,
          locked: wallet.locked,
          free: gt(wallet.balance, wallet.locked || '0')
            ? sub(wallet.balance, wallet.locked || '0')
            : '0',
          currency: wallet.currency,
        }
      : null,
  });
});

/**
 * Modify a pending LIMIT or STOP order. Only price/quantity/stopLoss/takeProfit can be changed.
 * For LIMIT orders sitting in the book, we cancel + re-add (loses time priority by design).
 *
 * Margin: changes to qty or price recompute the required margin against the
 * order's current state, then top-up or release the delta on the wallet so
 * the user can't escape the margin check by placing a tiny order and bumping
 * the size after the fact.
 */
const modifyOrder = asyncHandler(async (req, res) => {
  const { price, quantity, stopPrice, stopLoss, takeProfit } = req.body;
  const order = await Order.findOne({ _id: req.params.id, userId: req.userId });
  if (!order) throw new AppError('Order not found', 404);
  _assertAlgoAccount(req, order.accountId);

  // ─── Broker (A-book) orders are not editable from here ──────────────
  // A broker order's real twin is working at the user's broker; this doc is
  // only our mirror of it. Editing it here changed price/qty on the mirror
  // while the broker kept working the ORIGINAL order, and then ran the margin
  // reconciliation below — which locks REAL wallet money against an order that
  // holds no platform position and locked nothing to begin with
  // (lockedMargin '0'). Both halves are silent; neither is recoverable by the
  // user.
  //
  // Refusing rather than routing, deliberately: brokerOrder.service.modifyOrder
  // resolves the order through OrderSync (idempotency.findOwned), and orders
  // placed through destination='BROKER' are written by
  // brokerExecution.placeOrder, which creates no OrderSync row — so routing
  // there would fail with ORDER_NOT_FOUND after we had already mutated this
  // doc. Modify/cancel against the broker's own order id lives in the Broker
  // Terminal (PUT /api/broker/orders/:clientOrderId), which is where the
  // record that supports it exists.
  if (order.broker) {
    throw new AppError(
      `This order is working at ${order.broker} and cannot be edited from the platform — the change would never reach your broker. Modify or cancel it from the Broker Terminal.`,
      400,
      'BROKER_ORDER_NOT_MODIFIABLE'
    );
  }

  if (order.status !== ORDER_STATUS.PENDING) {
    throw new AppError('Only PENDING orders can be modified', 400);
  }
  if (order.type === 'MARKET') throw new AppError('MARKET orders cannot be modified', 400);
  if (order.type === 'STOP' && order.triggeredAt) {
    throw new AppError('Stop has already triggered and cannot be modified', 400);
  }
  // A new LIMIT price follows the rule a new order does (assertLimitSide):
  // moved onto the wrong side, the worker would fill it at once at that price.
  if (order.type === 'LIMIT' && price !== undefined && price !== null && price !== '') {
    assertLimitSide(await Instrument.findById(order.instrumentId).lean(), order.side, price);
  }

  // For LIMIT in book: remove first, then re-add with new params.
  // Routed through the engine's per-symbol queue so we don't mutate the
  // book mid-match for some other order on the same symbol.
  if (order.type === 'LIMIT') {
    await matchingEngine.removeFromBook(order.symbol, String(order._id), order.side, order.tenantId);
  }

  // Snapshot the pre-modify values so we can revert if margin top-up fails.
  const original = {
    price: order.price,
    quantity: order.quantity,
    stopPrice: order.stopPrice,
    stopLoss: order.stopLoss,
    takeProfit: order.takeProfit,
  };

  if (price != null) order.price = String(price);
  if (quantity != null) {
    if (!gt(quantity, '0')) throw new AppError('Quantity must be > 0', 400);
    order.quantity = String(quantity);
  }
  if (stopPrice != null) order.stopPrice = String(stopPrice);
  if (stopLoss !== undefined) order.stopLoss = stopLoss == null ? null : String(stopLoss);
  if (takeProfit !== undefined) order.takeProfit = takeProfit == null ? null : String(takeProfit);

  // Recompute required margin under the new params and reconcile against
  // the amount already locked. Lock more / release the delta as needed.
  const account = await TradingAccount.findById(order.accountId);
  const instrument = await Instrument.findById(order.instrumentId);
  if (account && instrument && (price != null || quantity != null || stopPrice != null)) {
    const { marginAmount: newMargin } = await _computeMarginToLock({
      instrument,
      side: order.side,
      type: order.type,
      qty: order.quantity,
      price: order.price,
      stopPrice: order.stopPrice,
      leverage: order.leverage,
      account,
      symbol: order.symbol,
    });
    const oldMargin = order.lockedMargin || '0';
    if (gt(newMargin, oldMargin)) {
      const topUp = sub(newMargin, oldMargin);
      try {
        await walletService.lockMargin({
          userId: order.userId,
          accountId: order.accountId,
          currency: account.baseCurrency || 'USD',
          amount: topUp,
          orderId: order._id,
          note: `Modify: top-up margin by ${topUp}`,
        });
      } catch (e) {
        // Insufficient free balance — revert the in-memory mutations so the
        // re-added book entry matches the persisted state, then refuse cleanly.
        // Use addToBook (queued) instead of submit() so the order is restored
        // exactly as it was, without re-running the matcher (which could
        // partially fill at the OLD price and produce surprising trades).
        order.price = original.price;
        order.quantity = original.quantity;
        order.stopPrice = original.stopPrice;
        order.stopLoss = original.stopLoss;
        order.takeProfit = original.takeProfit;
        if (order.type === 'LIMIT') {
          await matchingEngine.addToBook(order);
        }
        throw new AppError(`Modification rejected: ${e.message}`, 400);
      }
    } else if (gt(oldMargin, newMargin)) {
      const release = sub(oldMargin, newMargin);
      await walletService.releaseMargin({
        userId: order.userId,
        accountId: order.accountId,
        currency: account.baseCurrency || 'USD',
        amount: release,
        orderId: order._id,
        note: `Modify: released margin ${release}`,
      });
    }
    order.lockedMargin = newMargin;
  }

  // A modification must never execute the order.
  //
  // This used to call orderRouter.routeOrder() here, which SUBMITS: on a
  // B-book account _processBBookOrder fills at order.price on the spot, so
  // editing a pending order turned it straight into an open position no matter
  // where the market was — PENDING -> MODIFIED -> OPEN. Creating the same order
  // never did that; it is left PENDING for the trigger worker. The modify path
  // simply did not match the create path.
  //
  // Routing (A-book vs B-book) is decided at EXECUTION time by the worker's
  // own routeOrder call, which is where it belongs — an edit is not an
  // execution, and the account's bookType may even change in between.
  //
  // triggeredAt is cleared so the worker re-evaluates against the NEW price:
  // triggerLimitOrders / triggerStopOrders only pick up orders with
  // triggeredAt: null, so a stale stamp would leave the edited order frozen.
  order.triggeredAt = null;
  order.triggeredPrice = null;
  await order.save();

  if (order.type === 'LIMIT') {
    // Put it back on the internal book at its new price so depth and any
    // user-to-user match reflect the edit. Resting is not executing.
    await matchingEngine.addToBook(order);
  }
  sendSuccess(res, order);
});

/**
 * Refuse a stop loss or take profit that is ALREADY on its triggering side.
 *
 * `backgroundWorker.checkSlTp` closes a position the moment
 * `Instrument.lastPrice` crosses a level, and it compares INCLUSIVELY:
 *
 *   BUY   SL fires when lastPrice <= stopLoss ; TP when lastPrice >= takeProfit
 *   SELL  SL fires when lastPrice >= stopLoss ; TP when lastPrice <= takeProfit
 *
 * Nothing checked a new level against that, so dragging a stop onto the
 * wrong side of the mark saved happily and the next worker tick — up to a
 * few seconds later — closed the position. To the trader that reads as a
 * stop firing at a price it was never anywhere near.
 *
 * Mirrors the worker exactly, including the inclusive comparison: a level
 * set EQUAL to the mark does trigger, so it is refused too.
 *
 * Silent on purpose in two cases, because refusing would be wrong:
 *   • a null level — clearing protection can trigger nothing;
 *   • no lastPrice on the instrument — the worker skips those positions
 *     (`if (!inst || !inst.lastPrice) continue`), so nothing can fire, and
 *     refusing would make SL/TP unsettable on a symbol with no mark yet.
 *
 * @param {object} p
 * @param {'BUY'|'SELL'} p.side
 * @param {string|number|null} p.lastPrice   the worker's own price source
 * @param {string|number|null} [p.stopLoss]   undefined = not being changed
 * @param {string|number|null} [p.takeProfit] undefined = not being changed
 * @throws {AppError} 400 SL_WOULD_TRIGGER_IMMEDIATELY / TP_WOULD_TRIGGER_IMMEDIATELY
 */
function _assertProtectiveLevels({ side, lastPrice, stopLoss, takeProfit }) {
  const mark = Number(lastPrice);
  if (!Number.isFinite(mark) || mark <= 0) return; // no mark → nothing can fire

  const isBuy = String(side).toUpperCase() === 'BUY';

  // A level must be a real, positive number before it can be compared.
  // Without this, "abc" makes every comparison false and sails through the
  // guard into the database, where the worker reads it back as NaN.
  const level = (value, label, code) => {
    if (value === undefined || value === null) return null;
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) {
      throw new AppError(`${label} must be a positive price`, 400, code);
    }
    return n;
  };

  const sl = level(stopLoss, 'Stop loss', 'SL_INVALID');
  const tp = level(takeProfit, 'Take profit', 'TP_INVALID');

  const fmt = (n) => String(n);

  if (sl !== null) {
    const wouldFire = isBuy ? sl >= mark : sl <= mark;
    if (wouldFire) {
      throw new AppError(
        `Stop loss ${fmt(sl)} is already ${isBuy ? 'at or above' : 'at or below'} the current price ${fmt(mark)}, so it would close this position immediately. ` +
        `Place it ${isBuy ? 'below' : 'above'} ${fmt(mark)}.`,
        400,
        'SL_WOULD_TRIGGER_IMMEDIATELY',
        { side, lastPrice: fmt(mark), stopLoss: fmt(sl) },
      );
    }
  }

  if (tp !== null) {
    const wouldFire = isBuy ? tp <= mark : tp >= mark;
    if (wouldFire) {
      throw new AppError(
        `Take profit ${fmt(tp)} is already ${isBuy ? 'at or below' : 'at or above'} the current price ${fmt(mark)}, so it would close this position immediately. ` +
        `Place it ${isBuy ? 'above' : 'below'} ${fmt(mark)}.`,
        400,
        'TP_WOULD_TRIGGER_IMMEDIATELY',
        { side, lastPrice: fmt(mark), takeProfit: fmt(tp) },
      );
    }
  }
}

/**
 * Modify SL/TP on an open position (no new order created).
 * The background worker will close the position when price crosses these levels.
 */
const modifyPosition = asyncHandler(async (req, res) => {
  const { stopLoss, takeProfit } = req.body;
  // A broker row has no Position doc, and an SL/TP saved on our side would be
  // protection the broker never received — the one thing this feature must
  // never imply. Broker SL/TP travels with the order itself (see
  // brokerExecution._protectivePrice) or is set at the broker.
  _refuseBrokerPositionEdit(req.params.id, 'Editing stop loss / take profit');
  const position = await Position.findOne({ _id: req.params.id, userId: req.userId, status: 'OPEN' });
  if (position) _assertAlgoAccount(req, position.accountId);
  if (!position) throw new AppError('Position not found', 404);

  // Checked against the SAME price the trigger worker reads — the server's
  // bid for a BUY position, its ask for a SELL (utils/quotes) — so the answer
  // here and the worker's decision a second later cannot disagree.
  const inst = await Instrument.findById(position.instrumentId).select('lastPrice spreadValue spreadType').lean();
  _assertProtectiveLevels({
    side: position.side,
    lastPrice: require('../utils/quotes').closingQuote(inst, position.side),
    stopLoss,
    takeProfit,
  });

  if (stopLoss !== undefined) position.stopLoss = stopLoss == null ? null : String(stopLoss);
  if (takeProfit !== undefined) position.takeProfit = takeProfit == null ? null : String(takeProfit);
  await position.save();
  sendSuccess(res, position);

  // Copy-trading: propagate SL/TP to mirrored follower positions.
  setImmediate(async () => {
    try {
      const copyService = require('../services/copyTradingService');
      await copyService.onMasterSlTpChanged({ position });
    } catch (err) {
      console.error('[copyTrading] fan-out (sl/tp) failed:', err.message);
    }
  });
});

/**
 * Partially close a position by submitting an opposite-side market order
 * for the requested quantity (must be < position.quantity).
 *
 * Concurrency: the partialClosing flag is flipped atomically; if a second
 * partial-close request arrives while this one is in flight we reject with
 * 409 instead of letting both run and risk over-closing / flipping the
 * position into the opposite direction. The engine also caps qty at the
 * current position size as a defense-in-depth measure (closeOnly=true).
 */
const partialClose = asyncHandler(async (req, res) => {
  const { quantity } = req.body;
  // Refused for now rather than half-supported: this path builds an internal
  // opposite-side Order against a Position row that a broker position does not
  // have. (A partial broker close is a real capability —
  // brokerOrder.service.closePosition takes a qty — but it belongs in the
  // broker close path, not in this internal one.)
  _refuseBrokerPositionEdit(req.params.id, 'Partial close');
  if (!quantity || !gt(quantity, '0')) throw new AppError('Quantity must be > 0', 400);

  const qtyNum = Number(quantity);
  if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
    throw new AppError('Quantity must be a positive number', 400);
  }

  // Atomic claim: ensure (a) status=OPEN, (b) no other partial in flight, and
  // (c) current quantity strictly greater than the requested partial size.
  const position = await Position.findOneAndUpdate(
    {
      _id: req.params.id,
      userId: req.userId,
      status: 'OPEN',
      partialClosing: { $ne: true },
      $expr: { $gt: [{ $toDouble: '$quantity' }, qtyNum] },
      // An Algorooms token may claim only its own account's position.
      ...(req.algo ? { accountId: req.algo.accountId } : {}),
    },
    { $set: { partialClosing: true, partialClosingAt: new Date() } },
    { new: true }
  );
  if (!position) {
    const existing = await Position.findOne({ _id: req.params.id, userId: req.userId }).lean();
    if (existing) _assertAlgoAccount(req, existing.accountId);
    if (!existing) throw new AppError('Position not found', 404);
    if (existing.status !== 'OPEN') throw new AppError('Position not open', 409);
    if (existing.partialClosing) {
      throw new AppError('Another partial close is already in flight', 409, 'PARTIAL_IN_FLIGHT');
    }
    // The only remaining failure is qty >= position.quantity.
    throw new AppError('Use full close endpoint for closing the entire position', 400);
  }

  try {
    const oppositeSide = position.side === 'BUY' ? 'SELL' : 'BUY';
    const sourcePositionSide = position.positionSide || (position.side === 'BUY' ? 'LONG' : 'SHORT');
    const order = await Order.create({
      userId: req.userId,
      accountId: position.accountId,
      instrumentId: position.instrumentId,
      symbol: position.symbol,
      side: oppositeSide,
      positionSide: sourcePositionSide,
      type: ORDER_TYPE.MARKET,
      quantity: String(quantity),
      leverage: position.leverage,
      status: ORDER_STATUS.PENDING,
      ..._orderOrigin(req),
      closeOnly: true,
      reduceOnly: true,
    });
    const { settledOrder, executionSource } = await orderRouter.routeOrder({
      order,
      userId: req.userId,
    });
    return sendSuccess(res, { ...settledOrder.toObject?.() || settledOrder, executionSource });
  } finally {
    // Always clear the flag — finally guarantees we don't strand the
    // position with partialClosing=true on a thrown engine error.
    await Position.updateOne(
      { _id: position._id },
      { $set: { partialClosing: false } }
    );
  }
});

/**
 * Place an OCO (One-Cancels-Other) pair: typically a take-profit LIMIT and a stop-loss STOP.
 * Both orders share an ocoGroupId. When one fills or cancels, the worker cancels the other.
 *
 * Body: {
 *   accountId, symbol, side, quantity, leverage,
 *   limitPrice,  // for the take-profit leg
 *   stopPrice,   // for the stop-loss leg
 * }
 */
const placeOcoOrder = asyncHandler(async (req, res) => {
  const { accountId, symbol, side, quantity, limitPrice, stopPrice, leverage } = req.body;

  // Required-field & sanity validation up front.
  if (!symbol || typeof symbol !== 'string') throw new AppError('symbol required', 400);
  if (!accountId) throw new AppError('accountId required', 400);
  _assertAlgoAccount(req, accountId);
  if (!Object.values(ORDER_SIDE).includes(side)) throw new AppError('Invalid side', 400);
  if (!quantity || !gt(quantity, '0')) throw new AppError('Quantity must be > 0', 400);
  if (!limitPrice || !stopPrice) throw new AppError('limitPrice and stopPrice required for OCO', 400);
  if (!gt(limitPrice, '0')) throw new AppError('limitPrice must be > 0', 400);
  if (!gt(stopPrice, '0')) throw new AppError('stopPrice must be > 0', 400);

  const { v4: uuidv4 } = require('uuid');
  const ocoGroupId = uuidv4();

  const account = await TradingAccount.findOne({ _id: accountId, userId: req.userId, isActive: true });
  if (!account) throw new AppError('Account not found', 404);
  const instrument = await Instrument.findOne({ symbol: symbol.toUpperCase(), isActive: true });
  if (!instrument) throw new AppError('Instrument not active', 404);
  // The LIMIT leg is a limit like any other (assertLimitSide).
  assertLimitSide(instrument, side, limitPrice);

  // Validate min/max order size (same as placeOrder).
  if (instrument.minOrderSize && lt(quantity, instrument.minOrderSize)) {
    throw new AppError(
      `Quantity ${quantity} below minimum order size ${instrument.minOrderSize} for ${instrument.symbol}`,
      400
    );
  }
  if (instrument.maxOrderSize && gt(quantity, instrument.maxOrderSize)) {
    throw new AppError(
      `Quantity ${quantity} exceeds max order size ${instrument.maxOrderSize} for ${instrument.symbol}`,
      400
    );
  }

  // Priority-based leverage resolution (matches the single-order path):
  //   instrument.maxLeverage > account.leverage > SYSTEM_DEFAULT (100).
  // Instrument always wins when set, even if higher than account.
  const _SYSTEM_DEFAULT_LEV_OCO = 100;
  const _instMaxOco = Number(instrument.maxLeverage);
  const _hasInstCapOco = Number.isFinite(_instMaxOco) && _instMaxOco > 0;
  let _effectiveCapOco;
  if (_hasInstCapOco) {
    _effectiveCapOco = _instMaxOco;
  } else if (Number.isFinite(Number(account.leverage)) && Number(account.leverage) > 0) {
    _effectiveCapOco = Number(account.leverage);
  } else {
    _effectiveCapOco = _SYSTEM_DEFAULT_LEV_OCO;
  }
  let cappedLeverage = leverage != null ? Number(leverage) : _effectiveCapOco;
  if (cappedLeverage > _effectiveCapOco) cappedLeverage = _effectiveCapOco;
  if (!Number.isFinite(cappedLeverage) || cappedLeverage < 1) cappedLeverage = 1;

  // Margin: only ONE of the two legs ever fills (the other is cancelled by
  // the OCO worker), so we lock margin once at the worst-case price across
  // the two legs to avoid escaping the margin check by going OCO.
  const worstPrice = side === 'BUY'
    ? (gt(limitPrice, stopPrice) ? limitPrice : stopPrice)
    : (lt(limitPrice, stopPrice) ? limitPrice : stopPrice);

  const { marginAmount, openQty } = await _computeMarginToLock({
    instrument,
    side,
    type: ORDER_TYPE.LIMIT, // worst-case treated like LIMIT at worstPrice
    qty: String(quantity),
    price: String(worstPrice),
    leverage: cappedLeverage,
    account,
    symbol: instrument.symbol,
  });

  const limitOrder = await Order.create({
    userId: req.userId,
    accountId,
    instrumentId: instrument._id,
    symbol: instrument.symbol,
    side,
    type: ORDER_TYPE.LIMIT,
    quantity: String(quantity),
    price: String(limitPrice),
    leverage: cappedLeverage,
    ocoGroupId,
    status: ORDER_STATUS.PENDING,
    // Margin is tracked on the LIMIT leg only — when either fills, the
    // OCO worker cancels the other and (for the cancelled leg) doesn't try
    // to release margin a second time.
    lockedMargin: marginAmount,
  });

  const stopOrder = await Order.create({
    userId: req.userId,
    accountId,
    instrumentId: instrument._id,
    symbol: instrument.symbol,
    side,
    type: ORDER_TYPE.STOP,
    quantity: String(quantity),
    stopPrice: String(stopPrice),
    leverage: cappedLeverage,
    ocoGroupId,
    status: ORDER_STATUS.PENDING,
  });

  if (gt(marginAmount, '0')) {
    try {
      await walletService.lockMargin({
        userId: req.userId,
        accountId,
        currency: account.baseCurrency || 'USD',
        amount: marginAmount,
        orderId: limitOrder._id,
        note: `OCO margin: ${side} ${openQty} ${instrument.symbol} (group ${ocoGroupId})`,
      });
    } catch (e) {
      // Roll back both legs on margin failure so we don't leave dangling pending orders.
      limitOrder.status = ORDER_STATUS.REJECTED;
      limitOrder.rejectionReason = e.message;
      await limitOrder.save();
      stopOrder.status = ORDER_STATUS.REJECTED;
      stopOrder.rejectionReason = e.message;
      await stopOrder.save();
      throw e;
    }
  }

  // Both legs stay PENDING for the trigger workers, as a LIMIT and a STOP
  // from placeOrder do. The LIMIT leg used to be routed here at once — on a
  // B-book account that filled it on the spot at its own price, whatever the
  // market (see assertLimitSide). The worker routes it (A- or B-book) when
  // the market reaches it.
  sendSuccess(res, { ocoGroupId, limitOrder, stopOrder }, 201);
});

/**
 * Set or update a trailing stop loss on an open position.
 * Worker maintains the high-watermark and closes the position
 * when price retraces by `distance` from the best favorable level.
 *
 * Body: { distance: "100"  }   // distance in price units; null/0 to remove
 */
const setTrailingStop = asyncHandler(async (req, res) => {
  const { distance } = req.body;
  // The trailing stop is maintained by OUR worker against OUR Position rows.
  // A broker position has neither, so accepting one would display a trailing
  // stop that nothing is actually watching.
  _refuseBrokerPositionEdit(req.params.id, 'A trailing stop');
  const position = await Position.findOne({ _id: req.params.id, userId: req.userId, status: 'OPEN' });
  if (position) _assertAlgoAccount(req, position.accountId);
  if (!position) throw new AppError('Position not found', 404);

  if (distance == null || distance === '' || Number(distance) <= 0) {
    position.trailingDistance = null;
    position.trailingHighWatermark = null;
  } else {
    position.trailingDistance = String(distance);
    // Initialize watermark from current entry price (worker updates as market moves)
    if (!position.trailingHighWatermark) {
      const Instrument = require('../models/Instrument');
      const inst = await Instrument.findById(position.instrumentId).lean();
      position.trailingHighWatermark = inst?.lastPrice || position.entryPrice;
    }
  }
  await position.save();
  sendSuccess(res, position);
});

/**
 * Close every OPEN position for the authenticated user — "panic close"
 * button on the trader UI. Optional `accountId` body field scopes the
 * close to a single account.
 *
 * Each position is claimed atomically (OPEN → CLOSING) so we don't
 * race the worker's SL/TP path; on router failure we revert that
 * position to OPEN and continue with the rest.
 *
 * Returns { closed, failed } counts so the UI can show partial outcomes.
 */
const closeAllPositions = asyncHandler(async (req, res) => {
  let { accountId } = req.body || {};
  // An Algorooms token closes only its own account's book.
  if (req.algo) {
    _assertAlgoAccount(req, accountId || req.algo.accountId);
    accountId = req.algo.accountId;
  }
  const filter = { userId: req.userId, status: POSITION_STATUS.OPEN };
  if (accountId) filter.accountId = accountId;
  const positions = await Position.find(filter);

  let closed = 0;
  const failed = [];
  for (const pos of positions) {
    const claimed = await Position.findOneAndUpdate(
      { _id: pos._id, status: POSITION_STATUS.OPEN, settled: { $ne: true } },
      { $set: { status: POSITION_STATUS.CLOSING, closeReason: 'MANUAL' } },
      { new: true }
    );
    if (!claimed) continue; // already being closed
    const oppositeSide = pos.side === 'BUY' ? 'SELL' : 'BUY';
    const sourcePositionSide = pos.positionSide || (pos.side === 'BUY' ? 'LONG' : 'SHORT');
    const closingOrder = await Order.create({
      userId: req.userId,
      accountId: pos.accountId,
      instrumentId: pos.instrumentId,
      symbol: pos.symbol,
      side: oppositeSide,
      positionSide: sourcePositionSide,
      type: ORDER_TYPE.MARKET,
      quantity: pos.quantity,
      leverage: pos.leverage,
      status: ORDER_STATUS.PENDING,
      ..._orderOrigin(req),
      closeOnly: true,
      reduceOnly: true,
    });
    try {
      await orderRouter.routeOrder({ order: closingOrder, userId: req.userId });
      closed++;
      // Copy-trading fan-out — same as the single-close path (this was missing,
      // so bulk "Close All" never closed followers' mirrors nor wrote the CLOSE
      // event to the live feed). Deferred + best-effort so it never blocks/fails
      // the close.
      const closedId = pos._id;
      setImmediate(async () => {
        try {
          const settled = await Position.findById(closedId).lean();
          await require('../services/copyTradingService').onMasterPositionClosed({
            position: settled || pos,
            realizedPnl: settled?.realizedPnl,
          });
        } catch (err) {
          console.error('[copyTrading] fan-out (close-all) failed:', err.message);
        }
      });
    } catch (err) {
      await Position.updateOne(
        { _id: pos._id, status: POSITION_STATUS.CLOSING, settled: { $ne: true } },
        { $set: { status: POSITION_STATUS.OPEN } }
      );
      failed.push({ positionId: String(pos._id), symbol: pos.symbol, reason: err.message });
    }
  }
  sendSuccess(res, { closed, failed, total: positions.length });
});

/**
 * GET /api/trading/account-metrics?accountId=…
 *
 * The account's equity, used margin, free margin, floating P&L and margin
 * level — computed by riskService, which is the engine that also decides
 * margin calls and stop-outs.
 *
 * ── WHY THIS EXISTS ──────────────────────────────────────────────────
 * riskService.calculateAccountMetrics was reachable only through
 * GET /api/admin/accounts/:accountId/metrics — admin-only. A trader could
 * not read the numbers their own account is judged on, so the web client
 * recomputed them in the page (Trade.jsx:1471-1510), the wallet page
 * recomputed them differently again, and three incompatible margin-level
 * formulas grew up in the client.
 *
 * That is not a tidiness problem. These numbers decide whether a position
 * is liquidated, and a client that computes its own can show a trader a
 * margin level the engine does not agree with, right up until the stop-out
 * they were not expecting.
 *
 * One endpoint, one answer, and `asOf` says when it was true — figures
 * fetched seconds apart produce a margin level that never existed.
 * ─────────────────────────────────────────────────────────────────────
 *
 * Deliberately does NOT return the position rows. They have their own
 * endpoint; returning them here too would be the same rows from a second
 * moment, which is how two panels on one screen start disagreeing.
 */
const accountMetrics = asyncHandler(async (req, res) => {
  const { accountId } = req.query;
  if (!accountId) throw new AppError('accountId is required', 400);

  // Scoped to the caller. The admin route derives the owner FROM the
  // account, which is right for an admin and would be an account-number
  // enumeration hole here.
  const account = await TradingAccount.findOne({ _id: accountId, userId: req.userId });
  if (!account) throw new AppError('Account not found', 404);

  // Lazily required, matching the existing call site at line 751 — riskService
  // pulls in the models and this module is already heavy at import time.
  const riskService = require('../services/riskService');
  const m = await riskService.calculateAccountMetrics(
    req.userId,
    account._id,
    account.baseCurrency,
  );

  sendSuccess(res, {
    accountId: String(account._id),
    currency: String(account.baseCurrency || 'USD').toUpperCase(),
    balance: m.balance,
    equity: m.equity,
    usedMargin: m.usedMargin,
    freeMargin: m.freeMargin,
    unrealizedPnl: m.unrealizedPnl,
    // '0' when no margin is in use. The absence of a margin level and a
    // level of zero are different things, and the engine says '0' — so the
    // client decides how to render it, not this endpoint.
    marginLevel: m.marginLevel,
    asOf: new Date().toISOString(),
  });
});

module.exports = {
  placeOrder,
  accountMetrics,
  cancelOrder,
  listOpen,
  listHistory,
  listPositions,
  positionHistory,
  closePosition,
  closeAllPositions,
  modifyOrder,
  modifyPosition,
  partialClose,
  placeOcoOrder,
  setTrailingStop,
  // Exported for tests: pure, and the one place the trigger rules are
  // written down outside the worker itself.
  _assertProtectiveLevels,
};
