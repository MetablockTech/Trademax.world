/**
 * Order Router — single entry point for every order.
 *
 * Routing decision is now a GLOBAL platform setting (admin Settings page):
 *
 *   SystemSetting.routingMode === 'B_BOOK'  → internal execution (default)
 *   SystemSetting.routingMode === 'A_BOOK'  → forward to default LP provider
 *
 * Per-account bookType / lpProvider fields on TradingAccount are kept in
 * the schema for backward compatibility but are NOT read here. The whole
 * platform runs in one mode based on the admin toggle.
 *
 *   routeOrder({ order, userId })
 *     1. Load account + instrument (ownership + tradability checks)
 *     2. Read global routingMode + defaultLpProvider
 *     3. If A_BOOK: require defaultLpProvider != NONE, dispatch to LP
 *        If B_BOOK: dispatch to internal matching engine
 *     4. Stamp executionSource on the order
 *     5. Return { settledOrder, executionSource, book, reason }
 *
 * Backwards-compat: per-account fields (bookType / lpProvider) live in the
 * DB but no code branches on them. Per-user controls (riskOverride,
 * blockedInstruments) still apply — they're orthogonal.
 */
const TradingAccount = require('../models/TradingAccount');
const Instrument = require('../models/Instrument');
const User = require('../models/User');
const internalExec = require('./internalExecution.service');
const lpExec = require('./lpExecution.service');
const riskEngine = require('./riskEngine.service');
const systemSettings = require('./systemSettings.service');
const { AppError } = require('../utils/errors');
const RoutingDecision = require('../models/RoutingDecision');
const { mul } = require('../utils/decimal');
const {
  BOOK_TYPE,
  EXECUTION_MODE,
  ROUTING_RESULT,
  LP_PROVIDER,
  EXECUTION_SOURCE,
  ROUTING,
  ORDER_STATUS,
} = require('../config/constants');

/**
 * Resolve the effective routing mode for this order.
 *
 *   1. If the user has an explicit `riskOverride.routingMode`, that wins.
 *      Lets admin force individual users into A/B/HYBRID regardless of
 *      what the platform-wide toggle says.
 *   2. Otherwise the global SystemSetting.routingMode applies — the
 *      ACCOUNT'S broker's (a white-label broker runs its own book). Read for
 *      that broker explicitly: SL/TP, stop-outs and triggers route from
 *      workers, outside its request.
 *   3. Both default to B_BOOK if missing — safest fallback.
 */
const _resolveRoutingMode = async (user, tenantId = null) => {
  const userOverride = user?.riskOverride?.routingMode;
  if (userOverride && Object.values(EXECUTION_MODE).includes(userOverride)) {
    return { mode: userOverride, source: 'user' };
  }
  // Legacy values (A_BOOK/B_BOOK/HYBRID) are already valid EXECUTION_MODE
  // values, so old settings keep working after the 4-mode upgrade.
  const global = await systemSettings.getSetting('routingMode', { tenantId });
  const mode = Object.values(EXECUTION_MODE).includes(global) ? global : EXECUTION_MODE.B_BOOK;
  return { mode, source: 'global' };
};

/**
 * Pre-flight validations — pure, no side effects.
 *
 * `isTradingEnabled=false` blocks NEW exposure but never blocks a close
 * (closeOnly=true). Otherwise an admin freezing a user's account would
 * trap their open positions through SL/TP and the user couldn't liquidate.
 */
const _validate = (account, instrument, order) => {
  if (!account.isActive) {
    throw new AppError('Account is inactive', 403, 'ACCOUNT_INACTIVE');
  }
  // Both flags, like every other gate in this file. reduceOnly is the CURRENT
  // name for 'this order may only reduce exposure' and closeOnly the legacy
  // alias the workers still write; reading only the legacy one here meant a
  // close could clear assertMayTrade's outer gates and then be refused by this
  // one — trapping a trader in a position on a frozen account, which is the
  // single thing these validations promise never to do.
  const isClose = !!(order?.closeOnly || order?.reduceOnly);
  if (!isClose && account.isTradingEnabled === false) {
    throw new AppError('Trading is disabled on this account', 403, 'TRADING_DISABLED');
  }
  // Per-account admin block/suspend — affects ONLY this account, never the
  // user's other accounts. Closes stay allowed so positions can be liquidated.
  if (!isClose && account.status && account.status !== 'ACTIVE') {
    throw new AppError(
      `This account is ${account.status.toLowerCase()}. New orders are disabled — you can still close open positions.`,
      403,
      'ACCOUNT_BLOCKED'
    );
  }
  // Plan-driven suspension (over plan cap after a downgrade or payment
  // failure). Closes are still allowed so the user can liquidate to
  // withdraw funds — that's an explicit promise in the plan spec.
  if (!isClose && account.planSuspendedAt) {
    throw new AppError(
      'This account is suspended because it exceeds your current plan limit. Upgrade your plan to resume trading. You can still withdraw funds.',
      403,
      'ACCOUNT_PLAN_SUSPENDED'
    );
  }
  if (!instrument.isActive && !isClose) {
    throw new AppError(`Instrument ${instrument.symbol} is inactive`, 400, 'INSTRUMENT_INACTIVE');
  }
};

/**
 * Security under ban — new exposure refused, squaring off allowed. Exported
 * so the order controller can refuse a pending LIMIT/STOP at placement too
 * (those rest in the book and only reach assertMayTrade when they trigger).
 */
const assertNotBanned = (instrument, order) => {
  const isReducing = !!(order && (order.closeOnly || order.reduceOnly));
  if (isReducing || !instrument || instrument.isBanned !== true) return;
  const note = instrument.banMeta && instrument.banMeta.note ? ` (${instrument.banMeta.note})` : '';
  throw new AppError(
    `${instrument.symbol}: Security is under ban${note}. You can only square off existing positions.`,
    403,
    'SECURITY_UNDER_BAN'
  );
};

/**
 * Symbol disabled by the Manager (Instruments → Disable trading) — Buy / Sell
 * refused, squaring off allowed. Exported so the order controller refuses a
 * pending LIMIT/STOP at placement too, like assertNotBanned.
 */
const assertTradingEnabled = (instrument, order) => {
  const isReducing = !!(order && (order.closeOnly || order.reduceOnly));
  if (isReducing || !instrument || instrument.tradingEnabled !== false) return;
  throw new AppError(
    `Trading is disabled for ${instrument.symbol}. You can still close existing positions.`,
    403,
    'TRADING_DISABLED_FOR_INSTRUMENT'
  );
};

/**
 * Every "may this user open new exposure here?" rule, in one place.
 *
 * Extracted so the BROKER path can enforce them too. It returns from
 * orderController before routeOrder is ever called, so an admin blocking an
 * account, suspending it, stopping it out, disabling an instrument or blocking
 * a symbol for one user had NO effect on an order sent to that user's own
 * broker — while the same order on the internal engine was refused. The
 * comment below about "a frontend that hides the button is not a control"
 * applies exactly as much to the broker venue.
 *
 * Callers must pass the user doc when they already hold it; otherwise it is
 * read here.
 */
const assertMayTrade = async ({ account, instrument, user, userId, order }) => {
  const u = user !== undefined
    ? user
    : await User.findById(userId).select('blockedInstruments').lean();

  // Anything that only reduces existing exposure bypasses every "may this user
  // open here?" gate below. Both flags mean that; reduceOnly is the current
  // one, closeOnly the legacy alias still written by the workers.
  const isReducing = !!(order.closeOnly || order.reduceOnly);

  if (!isReducing) {
    // Account has been stopped out — equity hit zero and it was liquidated.
    // Checked before anything else because it is the strongest signal there
    // is: this account has no equity to support new exposure. The stop-out
    // sweep writes this latch BEFORE closing any position, so an order racing
    // the liquidation loses. Reducing orders are exempt (there is nothing left
    // to reduce after a full stop-out, but a partial or in-flight close must
    // never be blocked). Funding the account clears it.
    if (account.status === 'STOPPED_OUT') {
      throw new AppError(
        'This account was stopped out when its equity reached zero. Contact your Manager to add funds and resume trading.',
        403,
        'ACCOUNT_STOPPED_OUT'
      );
    }
    // Instrument-level trading switch (admin disable). Checked HERE rather
    // than only at the controller because every order path — market, limit,
    // stop, copy-trading, API — funnels through this router, and a frontend
    // that hides the button is not a control. Deliberately allows closes: an
    // instrument being disabled must never leave a user unable to exit.
    assertTradingEnabled(instrument, order);
    assertNotBanned(instrument, order);
    // Per-user symbol block list. Same close-is-always-allowed rule.
    if (Array.isArray(u?.blockedInstruments) && u.blockedInstruments.includes(instrument.symbol)) {
      throw new AppError(
        `Instrument ${instrument.symbol} is blocked for this user`,
        403,
        'INSTRUMENT_BLOCKED'
      );
    }
  }

  _validate(account, instrument, order);

  // 1b. Optional per-instrument DAILY volume cap. No-op when the instrument
  //     is unlimited (default) or for closing orders. Rejects an opening
  //     order that would push the symbol's daily used volume past the limit.
  await require('./volumeLimitService').assertWithinDailyLimit(instrument, order);

  // 1c. Optional per-instrument LIFETIME volume cap, PER USER. No-op when
  //     unlimited or for closing orders. Rejects an opening order that would
  //     push THIS user's cumulative executed volume past the symbol's lifetime
  //     limit for its side. Runs here so it covers every order path (market /
  //     limit / stop / copy / API).
  await require('./lifetimeVolumeLimitService').assertWithinLifetimeLimit(instrument, order);
};

const routeOrder = async ({ order, userId }) => {
  // 0. Instant plan enforcement — resolving the effective plan suspends the
  //    user's over-cap accounts the MOMENT a paid subscription lapses (no
  //    waiting for the hourly sweep). Done before the account read below so the
  //    freshly-loaded account reflects any just-applied suspension and
  //    _validate blocks new orders. Non-fatal — never block trading on this.
  try { await require('./subscriptionService').getEffectivePlan(userId); } catch (_) { /* */ }

  // 1. Load account + instrument + user in PARALLEL — independent reads, so
  //    this cuts ~2 sequential DB round-trips off the order hot path.
  const [account, instrument, user] = await Promise.all([
    TradingAccount.findById(order.accountId),
    Instrument.findById(order.instrumentId),
    User.findById(userId).select('blockedInstruments riskOverride userGroup').lean(),
  ]);
  if (!account) throw new AppError('Account not found', 404, 'ACCOUNT_NOT_FOUND');
  if (String(account.userId) !== String(userId)) {
    throw new AppError('Account does not belong to user', 403, 'ACCOUNT_FORBIDDEN');
  }
  if (!instrument) throw new AppError('Instrument not found', 404, 'INSTRUMENT_NOT_FOUND');

  await assertMayTrade({ account, instrument, user, order });

  // 2. Resolve the execution MODE — per-user override wins, else global.
  const { mode: executionMode, source: modeSource } = await _resolveRoutingMode(user, account.tenantId || null);

  // 3. Resolve the concrete VENUE (routingResult). HYBRID delegates to the
  //    risk engine, which picks INTERNAL_MATCHING | B_BOOK | A_BOOK | REJECT.
  let routingResult = executionMode;
  let reason = `${modeSource}.executionMode=${executionMode}`;
  let riskEngineReason = null;
  if (executionMode === EXECUTION_MODE.HYBRID) {
    const decision = await riskEngine.decideHybridRoute({
      userId, instrument, account,
      order: { quantity: order.quantity, price: order.price, side: order.side, closeOnly: order.closeOnly },
    });
    routingResult = decision.route;
    riskEngineReason = decision.reason;
    reason = `HYBRID → ${routingResult} (${decision.reason})`;
  }

  const notional = Number(mul(order.quantity || '0', order.price || instrument.lastPrice || '0')) || 0;
  const audit = async (result) => {
    try {
      await RoutingDecision.create({
        orderId: order._id, userId, accountId: order.accountId,
        symbol: instrument.symbol, side: order.side,
        executionMode, routingResult: result, notional, reason, riskEngineReason, modeSource,
      });
    } catch (_) { /* audit must never block execution */ }
  };

  // 3a. Risk engine can reject outright (e.g. exposure cap breached).
  if (routingResult === 'REJECT' || routingResult === 'REJECTED') {
    order.status = ORDER_STATUS.REJECTED;
    order.executionMode = executionMode;
    order.rejectionReason = `Routing rejected: ${riskEngineReason || reason}`;
    await order.save();
    // Released here too: this path THROWS, so the cleanup at the end of
    // routeOrder never runs for it.
    try {
      const { releaseUnfilledMargin } = require('./orderMargin.service');
      await releaseUnfilledMargin(order, 'Routing rejected');
    } catch (_) { /* reconciliation sweep is the backstop */ }
    audit('REJECTED'); // fire-and-forget: routing-decision log is non-critical
    throw new AppError(order.rejectionReason, 400, 'ROUTING_REJECTED');
  }

  // 4. A-book needs a configured LP. Clear error if missing.
  let lpProvider = LP_PROVIDER.NONE;
  if (routingResult === ROUTING_RESULT.A_BOOK) {
    lpProvider = (await systemSettings.getSetting('defaultLpProvider', { tenantId: account.tenantId || null })) || LP_PROVIDER.NONE;
    if (!lpProvider || lpProvider === LP_PROVIDER.NONE) {
      throw new AppError(
        'LP provider is not configured. Please configure default LP before using A-Book mode.',
        400,
        'LP_PROVIDER_NOT_CONFIGURED'
      );
    }
    // A white-label broker hedges at its OWN LP account — never the
    // platform's. Refused here, before anything is stamped, when it has none.
    try {
      await require('../adapters/lp').adapterForTenant(lpProvider, account.tenantId || null);
    } catch (e) {
      throw new AppError(e.message, e.statusCode || 400, e.code || 'LP_PROVIDER_NOT_CONFIGURED');
    }
  }

  // 5. Stamp execution metadata BEFORE submitting.
  const isHybrid = executionMode === EXECUTION_MODE.HYBRID;
  order.executionMode = executionMode;
  order.routingResult = routingResult;
  if (routingResult === ROUTING_RESULT.A_BOOK) {
    order.routing = ROUTING.EXTERNAL;
    order.executionSource = isHybrid ? EXECUTION_SOURCE.HYBRID_LP : EXECUTION_SOURCE.LP;
  } else if (routingResult === ROUTING_RESULT.INTERNAL_MATCHING) {
    order.routing = ROUTING.INTERNAL_MATCHING;
    order.executionSource = isHybrid ? EXECUTION_SOURCE.HYBRID_INTERNAL_MATCHING : EXECUTION_SOURCE.INTERNAL_MATCHING;
  } else { // B_BOOK
    order.routing = ROUTING.B_BOOK;
    order.executionSource = isHybrid ? EXECUTION_SOURCE.HYBRID_INTERNAL : EXECUTION_SOURCE.INTERNAL;
  }
  // Routing metadata is stamped on the in-memory `order` above. Every dispatch
  // path (internalExec → engine, lpExec) persists the order with its fill /
  // reject save, so we skip a redundant save here — one fewer write per order.
  audit(routingResult); // fire-and-forget: routing-decision log is non-critical

  // 6. Dispatch.
  //    A_BOOK → LP adapter. INTERNAL_MATCHING + B_BOOK both go through the
  //    matching engine, which branches on order.routing:
  //      INTERNAL_MATCHING → user↔user order-book match (broker not counterparty)
  //      B_BOOK            → broker-counterparty fill at internal price
  let settledOrder;
  if (routingResult === ROUTING_RESULT.A_BOOK) {
    settledOrder = await lpExec.execute({
      order,
      account: { ...account.toObject(), lpProvider },
      instrument,
    });
  } else {
    settledOrder = await internalExec.execute(order);
  }

  // Give back the margin of anything that ended without filling.
  //
  // Every rejection inside the engine / LP path sets REJECTED and returns —
  // none of them released the margin `lockMargin` reserved at creation, so a
  // rejected order left funds locked with nothing in the Pending tab to
  // explain them, and each retry leaked a little more. Doing it HERE, at the
  // one point every execution path comes back through, is why a tenth
  // rejection site added later cannot reintroduce the leak.
  try {
    const settled = settledOrder || order;
    if (settled && [ORDER_STATUS.REJECTED, ORDER_STATUS.CANCELLED, ORDER_STATUS.EXPIRED].includes(settled.status)) {
      const { releaseUnfilledMargin } = require('./orderMargin.service');
      await releaseUnfilledMargin(settled, `Order ${settled.status}`);
    }
  } catch (e) {
    // Never let the cleanup turn a completed routing decision into a failure —
    // the reconciliation sweep is the backstop.
    console.error('[orderRouter] margin release after terminal order failed:', e.message);
  }

  return { settledOrder, executionMode, routingResult, executionSource: order.executionSource, reason };
};

/**
 * routeCancel — symmetrical helper for cancels. Routes via the same path
 * the original order took (read from order.executionSource).
 */
const routeCancel = async ({ order }) => {
  if (order.executionSource === EXECUTION_SOURCE.LP || order.executionSource === EXECUTION_SOURCE.HYBRID_LP) {
    const account = await TradingAccount.findById(order.accountId);
    const lpProvider = (await systemSettings.getSetting('defaultLpProvider', { tenantId: account.tenantId || null })) || LP_PROVIDER.NONE;
    return lpExec.cancel({ order, account: { ...account.toObject(), lpProvider } });
  }
  return internalExec.cancel(order);
};

module.exports = { routeOrder, routeCancel, assertMayTrade, assertNotBanned, assertTradingEnabled };
