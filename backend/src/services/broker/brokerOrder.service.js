/**
 * brokerOrder.service.js — CQRS COMMAND side.
 *
 * Commands: Place Order · Modify · Cancel
 *
 * The full path of a single order:
 *
 *   Created → Validated → Queued → Broker Accepted → Exchange Accepted →
 *   Partially Filled → Filled | Cancelled | Rejected
 *
 * Each arrow writes a timestamp on OrderSync and an immutable OrderAudit row,
 * so the lifecycle is reconstructable after the fact.
 *
 * Guarantees:
 *   - IDEMPOTENT. A clientOrderId is claimed via a unique index before the
 *     broker is called. A repeat submission replays the stored ack.
 *   - RECONCILED. If a place times out we don't guess: we ask the broker
 *     whether it saw our clientOrderId (Dhan indexes it as correlationId)
 *     before deciding the order failed.
 *   - VALIDATED. Market hours, quantity, price and product rules are checked
 *     before the request is queued, so obviously-doomed orders never consume
 *     rate-limit budget.
 */

const OrderSync = require('../../models/OrderSync');
const router = require('../../brokers/BrokerRouter');
const idempotency = require('./idempotency.service');
const audit = require('./brokerAudit.service');
const cache = require('./cache');
const marketHours = require('../marketHours');
const catalog = require('./instrumentCatalog.service');
const { BrokerError, ERROR_CODE } = require('../../brokers/base/BrokerError');
const registry = require('../../brokers/registry');
const {
  ORDER_STATUS, STATUS_RANK, STATUS_TIMELINE_FIELD, TERMINAL_STATUSES, isTerminal,
  ORDER_SIDE, ORDER_TYPE, PRODUCT_TYPE, VALIDITY, EXCHANGE_SESSION_KEY,
  UPDATE_SOURCE, PRIORITY, MARKET, CAPABILITY, isIndianExchange,
} = require('../../brokers/constants');

const STAGE = audit.STAGE;

/**
 * Which market a broker executes on — the one fact that decides whether an order
 * is exchange-traded or OTC, and therefore whether an exchange, a product type
 * and whole-number quantities are meaningful.
 *
 * INDIAN  → NSE/BSE/… segments, MIS/CNC products, indivisible shares/contracts.
 * FOREX   → MT4/MT5 through MetaApi. No exchange, no product, sized in LOTS
 *           (0.01 minimum), open 24×5 on its own calendar.
 * CRYPTO  → 24/7, fractional coins.
 *
 * Unknown brokers fall back to INDIAN; the dispatch below raises the precise
 * UNKNOWN_BROKER error, and guessing OTC here would skip real Indian checks.
 */
function marketOf(broker) {
  try {
    const markets = registry.get(broker).markets || [];
    return markets.includes(MARKET.INDIAN) ? MARKET.INDIAN : (markets[0] || MARKET.INDIAN);
  } catch (_) {
    return MARKET.INDIAN;
  }
}

/**
 * Venues where a "position" is only the NET of the day's trades, so an
 * opposite-side MARKET order genuinely flattens it: the Indian exchange
 * segments, and crypto spot (selling reduces the coin balance). Everything
 * else is presumed NOT to net — the failure mode is a doubled position on a
 * real, funded account, not a refused click.
 *
 * FOREX/CFD is deliberately absent, and provably belongs outside: MetaApi
 * accounts run ACCOUNT_MARGIN_MODE_RETAIL_HEDGING, IG's place-order body sets
 * `forceOpen: true` ("open a new deal, do not close an existing one"), and
 * OANDA reports a long AND a short leg for the same instrument
 * (oanda/mappers.toPositions) — proof one account holds both at once.
 *
 * Mirrors brokerExecution.service.NETTING_MARKETS. The two close paths must
 * never disagree about which venues net.
 */
const NETTING_MARKETS = new Set([MARKET.INDIAN, MARKET.CRYPTO]);

/**
 * Which market a POSITION actually lives on — a different question from
 * marketOf() above, and one that has to be answered differently.
 *
 * marketOf() answers "how do I validate an order for this broker?", so it
 * guesses INDIAN for anything it does not recognise; a wrong guess there costs
 * a spurious validation error. A wrong guess HERE costs a second live position
 * on a real account, so this returns null when the venue cannot be established
 * and the caller refuses rather than falling through.
 *
 * The position's own exchange decides — every adapter tags one, either an
 * Indian segment (NSE/NFO/…) or the OTC venue AS the market ('FOREX',
 * 'CRYPTO'). The broker's declared markets are the fallback, and only when it
 * declares exactly one: a broker serving two markets cannot answer for a
 * position whose venue we failed to read.
 *
 * Deliberately mirrors brokerExecution.service._marketFor.
 */
function venueMarketOf(exchange, broker) {
  const venue = String(exchange || '').toUpperCase();
  if (isIndianExchange(venue)) return MARKET.INDIAN;
  if (MARKET[venue]) return venue;
  let declared = [];
  try { declared = registry.get(broker).markets || []; } catch (_) { /* not registered */ }
  return declared.length === 1 ? declared[0] : null;
}

// ─── Lifecycle helper ────────────────────────────────────────────────
/**
 * Move an order to a new status, stamping the timeline and writing the audit
 * row. Refuses to move backwards: a late EXCHANGE_ACCEPTED arriving after a
 * FILLED (out-of-order websocket delivery is normal) is dropped.
 */
async function transition(doc, toStatus, opts = {}) {
  const from = doc.status;
  if (from === toStatus && !opts.force) return doc;
  if (isTerminal(from) && !opts.force) return doc;                 // terminal is final
  if ((STATUS_RANK[toStatus] || 0) < (STATUS_RANK[from] || 0) && !opts.force) return doc;

  const now = new Date();
  const set = {
    status: toStatus,
    previousStatus: from,
    [`timeline.${STATUS_TIMELINE_FIELD[toStatus]}`]: now,
    lastUpdateSource: opts.source || UPDATE_SOURCE.API,
  };
  if (opts.statusMessage !== undefined) set.statusMessage = opts.statusMessage;
  if (opts.brokerOrderId) set.brokerOrderId = opts.brokerOrderId;
  if (opts.exchangeOrderId) set.exchangeOrderId = opts.exchangeOrderId;
  if (opts.filledQty != null) set.filledQty = opts.filledQty;
  if (opts.pendingQty != null) set.pendingQty = opts.pendingQty;
  if (opts.averagePrice != null) set.averagePrice = opts.averagePrice;
  if (opts.response) set.response = { ...opts.response, at: now };
  if (opts.error) set.error = { ...opts.error, at: now };
  if (opts.extra) Object.assign(set, opts.extra);

  // Guard the write itself so two concurrent updates (REST ack + websocket)
  // can't both apply — whichever lands first wins, the other no-ops.
  const updated = await OrderSync.findOneAndUpdate(
    { _id: doc._id, status: from },
    { $set: set },
    { new: true }
  );
  const result = updated || doc;

  audit.transition({
    clientOrderId: doc.clientOrderId,
    orderSyncId: doc._id,
    userId: doc.userId,
    broker: doc.broker,
    brokerOrderId: opts.brokerOrderId || doc.brokerOrderId,
    fromStatus: from,
    toStatus,
    source: opts.source || UPDATE_SOURCE.API,
    actor: opts.actor || 'SYSTEM',
    message: opts.statusMessage || null,
    snapshot: opts.snapshot || null,
    requestId: opts.requestId || doc.requestId,
    latencyMs: opts.latencyMs,
  });

  return result;
}

// ─── Validation ──────────────────────────────────────────────────────
/**
 * Pre-trade validation. Runs BEFORE the queue so a bad order costs nothing.
 * Schema shape is already guaranteed by the zod layer at the route; this is
 * the business layer: market session, lot size, circuits, price sanity.
 */
async function validateOrder(req, { broker }) {
  const errors = [];
  const market = marketOf(broker);
  const isIndian = market === MARKET.INDIAN;

  if (!Object.values(ORDER_SIDE).includes(req.side)) errors.push('side must be BUY or SELL');
  if (!Object.values(ORDER_TYPE).includes(req.orderType)) errors.push('invalid orderType');
  // Product type is an exchange concept (MIS/CNC/MTF). OTC brokers have none —
  // one sent by an older client is simply ignored, not an error.
  if (isIndian && !Object.values(PRODUCT_TYPE).includes(req.productType)) errors.push('invalid productType');
  if (req.validity && !Object.values(VALIDITY).includes(req.validity)) errors.push('invalid validity');

  const qty = Number(req.qty);
  if (!Number.isFinite(qty) || qty <= 0) errors.push('qty must be greater than 0');
  // Shares and contracts are indivisible. MT lots (0.01) and crypto are not —
  // rounding a forex order up to 1.00 lot would be a 100x position.
  else if (isIndian && Math.trunc(qty) !== qty) errors.push('qty must be a positive whole number');

  // LIMIT/SL need a price; SL/SL_M need a trigger.
  if ([ORDER_TYPE.LIMIT, ORDER_TYPE.SL].includes(req.orderType) && !(Number(req.price) > 0)) {
    errors.push(`${req.orderType} orders need a price`);
  }
  if ([ORDER_TYPE.SL, ORDER_TYPE.SL_M].includes(req.orderType) && !(Number(req.triggerPrice) > 0)) {
    errors.push(`${req.orderType} orders need a triggerPrice`);
  }
  if (req.disclosedQty != null && Number(req.disclosedQty) > qty) {
    errors.push('disclosedQty cannot exceed qty');
  }
  if (errors.length) throw BrokerError.validation(errors[0], { errors }, broker);

  // Instrument rules from the platform catalogue — broker-neutral on purpose:
  // lot size and circuits are exchange properties, so switching broker must
  // not change what we accept. Symbol → broker token happens in the adapter.
  // Best-effort: these checks run only when we actually have catalogue
  // metadata. A missing row is NOT fatal here — the broker adapter's symbol
  // resolver is the single authority on whether the symbol is tradable through
  // this broker, and it raises a precise SYMBOL_NOT_FOUND (with import
  // guidance) if it can't map the symbol to a broker security id. Blocking
  // here too would surface a vaguer "not in catalogue" first.
  // Only an Indian order carries a meaningful exchange to narrow the lookup by;
  // for OTC venues the symbol alone is the key.
  const instrument = await catalog.lookup({
    symbol: req.symbol,
    exchange: isIndian ? req.exchange : undefined,
    provider: broker,
  });

  // Lot size and freeze limits are EXCHANGE rules, so they apply only to
  // exchange-traded orders. An MT lot is a different unit entirely — checking
  // `0.01 % lotSize` would reject every valid forex order.
  if (isIndian && instrument && instrument.lotSize && instrument.lotSize > 1 && qty % instrument.lotSize !== 0) {
    throw new BrokerError(
      ERROR_CODE.QUANTITY_ERROR,
      `${req.symbol} trades in lots of ${instrument.lotSize}. Order quantity must be a multiple of ${instrument.lotSize}.`,
      { broker, details: { lotSize: instrument.lotSize, qty } }
    );
  }
  if (isIndian && instrument && instrument.freezeQty && qty > instrument.freezeQty) {
    throw new BrokerError(
      ERROR_CODE.QUANTITY_ERROR,
      `${req.symbol} has an exchange freeze limit of ${instrument.freezeQty} per order. Split the order.`,
      { broker, details: { freezeQty: instrument.freezeQty, qty } }
    );
  }
  const price = Number(req.price) || 0;
  if (instrument && price > 0) {
    if (instrument.upperCircuit && price > instrument.upperCircuit) {
      throw new BrokerError(ERROR_CODE.PRICE_ERROR, `Price is above today's upper circuit (${instrument.upperCircuit}).`, { broker });
    }
    if (instrument.lowerCircuit && price < instrument.lowerCircuit) {
      throw new BrokerError(ERROR_CODE.PRICE_ERROR, `Price is below today's lower circuit (${instrument.lowerCircuit}).`, { broker });
    }
  }

  // An OTC broker cannot reach an Indian exchange, so whatever the client sent
  // is meaningless there — the venue IS the broker's market. Overriding rather
  // than trusting `req.exchange` also means an older client still defaulting to
  // "NSE" places a correct forex order instead of one gated on NSE's hours.
  const exchange = isIndian ? (req.exchange || (instrument && instrument.exchange)) : market;
  if (!exchange) {
    throw BrokerError.validation(`Specify the exchange for ${req.symbol} (it is listed on more than one).`, null, broker);
  }

  // Market session — AMO orders are explicitly allowed outside hours.
  // Uses the platform's own calendar (services/marketHours.js), the same one the
  // forex/crypto engine trusts, so there is a single answer to "is NSE open?" —
  // and to "is forex open?" — across the whole product. OTC venues are not in
  // the exchange table at all; they are sessioned by category (FOREX 24×5,
  // CRYPTO 24/7), and AMO is not a thing there.
  // An OTC venue is sessioned by CATEGORY — and a single broker carries more
  // than one. A MetaTrader account quotes BTCUSD right next to EURUSD, but its
  // descriptor says `markets: ['FOREX']`, so taking the category from the
  // BROKER closed every crypto order for the forex weekend even though crypto
  // trades 24/7. The INSTRUMENT's own category is the right answer; the
  // broker's market is only the fallback when the symbol isn't in the
  // catalogue. (marketHours.getCategorySession already knows CRYPTO = 24/7 and
  // FOREX/COMMODITY/INDEX = 24×5.)
  const otcCategory = (instrument && String(instrument.category || '').toUpperCase()) || market;

  if (!req.amo) {
    const session = isIndian
      ? marketHours.getSession(EXCHANGE_SESSION_KEY[exchange] || exchange)
      : marketHours.getCategorySession(otcCategory);
    if (!session.isOpen) {
      // Name what is actually closed. Saying "FOREX is closed" while the user
      // is trying to buy BTCUSD is how this bug stayed invisible.
      const venue = isIndian ? exchange : otcCategory;
      throw new BrokerError(
        session.state === 'HOLIDAY' || session.state === 'WEEKEND' ? ERROR_CODE.EXCHANGE_CLOSED : ERROR_CODE.MARKET_CLOSED,
        `${venue} is ${String(session.state).toLowerCase().replace('_', '-')} (${session.reason}).`
        + (isIndian ? ' Place an AMO order instead.' : ''),
        { broker, details: { exchange, category: isIndian ? undefined : otcCategory, session } }
      );
    }
  }

  return {
    ...req,
    qty,
    exchange,
    // Pass-through only. The adapter resolves the broker's own instrument id;
    // this service must never learn what a "securityId" means to a broker.
    securityId: req.securityId || null,
    price: Number(req.price) || 0,
    triggerPrice: Number(req.triggerPrice) || 0,
    validity: req.validity || VALIDITY.DAY,
    disclosedQty: Number(req.disclosedQty) || 0,
    amo: !!req.amo,
  };
}

// ─── COMMAND: place ──────────────────────────────────────────────────
/**
 * @param {object} ctx  { userId, requestId, actor? }
 * @param {object} input normalized order request from the controller
 * @returns {Promise<object>} normalized ack { success, broker, orderId, status, message }
 */
async function placeOrder(ctx, input) {
  const { userId, requestId } = ctx;
  const startedAt = Date.now();

  // 1. WHICH BROKER — explicit, or the user's default.
  const connection = await router.resolve({ userId, broker: input.broker });
  const broker = connection.broker;

  audit.log({
    userId, broker, stage: STAGE.REQUEST, action: 'placeOrder', requestId,
    message: `${input.side} ${input.qty} ${input.symbol}`,
    payload: { request: input },
  });

  // 2. IDEMPOTENCY — claim the id before anything else can happen.
  const clientOrderId = idempotency.resolveClientOrderId(input.clientOrderId);

  // 3. VALIDATE.
  let validated;
  try {
    validated = await validateOrder({ ...input, clientOrderId }, { broker });
  } catch (err) {
    const e = BrokerError.from(err, broker);
    audit.recordError(e, { userId, broker, operation: 'placeOrder', requestId, clientOrderId, context: { input } });
    throw e;
  }

  const request = {
    symbol: validated.symbol,
    exchange: validated.exchange,
    securityId: validated.securityId,
    side: validated.side,
    qty: validated.qty,
    orderType: validated.orderType,
    productType: validated.productType,
    price: validated.price,
    triggerPrice: validated.triggerPrice,
    validity: validated.validity,
    disclosedQty: validated.disclosedQty,
    amo: validated.amo,
    tag: validated.tag || null,
  };

  const { created, doc } = await idempotency.reserve({
    userId, broker, connectionId: connection.id, clientOrderId, request, requestId,
  });

  if (!created) {
    const decision = idempotency.replayDecision(doc);
    if (decision.replay) {
      audit.log({
        userId, broker, stage: STAGE.RESPONSE, action: 'placeOrder:duplicate', requestId, clientOrderId,
        message: 'Idempotent replay — order not resent',
      });
      return decision.ack;
    }
    // Previous attempt never reached the broker: allow this one to proceed on
    // the same row instead of minting a new (untracked) order id.
  }

  let order = created ? doc : await OrderSync.findById(doc._id);

  // Re-driving a FAILED row: FAILED is terminal, and `transition()` refuses to
  // leave a terminal state — so without an explicit reset the retry would be
  // sent to the broker while the record stayed stuck on FAILED. Reset it to
  // CREATED first; the attempt counter and the audit trail preserve the
  // history of the failed try.
  if (!created && order.status === ORDER_STATUS.FAILED) {
    order = await transition(order, ORDER_STATUS.CREATED, {
      force: true,
      requestId,
      actor: ctx.actor || 'USER',
      source: UPDATE_SOURCE.API,
      statusMessage: 'Retrying an order that never reached the broker.',
      error: { code: null, message: null },
    });
  }

  // 4. Created → Validated → Queued
  order = await transition(order, ORDER_STATUS.VALIDATED, { requestId, actor: ctx.actor || 'USER', source: UPDATE_SOURCE.API });
  order = await transition(order, ORDER_STATUS.QUEUED, { requestId, actor: 'SYSTEM', source: UPDATE_SOURCE.API });

  // 5. Queue → Rate limiter → Adapter.
  //    maxRetries is 0 for place: a retried place after an ambiguous timeout
  //    risks a duplicate live order. We reconcile by clientOrderId instead.
  try {
    const ack = await router.commands.placeOrder(
      { userId, broker, connection, requestId },
      { ...request, clientOrderId }
    );

    const brokerLatencyMs = Date.now() - startedAt;
    order = await transition(order, ack.status || ORDER_STATUS.BROKER_ACCEPTED, {
      brokerOrderId: ack.orderId,
      statusMessage: ack.message,
      response: { success: true, orderId: ack.orderId, status: ack.status, message: ack.message },
      requestId,
      source: UPDATE_SOURCE.API,
      actor: 'BROKER',
      latencyMs: brokerLatencyMs,
      extra: { brokerLatencyMs, attempts: (order.attempts || 0) + 1 },
    });

    await cache.invalidateUser(userId, broker);
    audit.log({
      userId, broker, stage: STAGE.RESPONSE, action: 'placeOrder', requestId, clientOrderId,
      brokerOrderId: ack.orderId, success: true, durationMs: brokerLatencyMs,
      message: `Order accepted by ${broker}`,
    });

    _pushToClient(userId, order);
    return { ...ack, clientOrderId, status: order.status };
  } catch (rawErr) {
    const err = BrokerError.from(rawErr, broker);

    // 6. AMBIGUOUS FAILURE → RECONCILE, never assume.
    // A timeout/network error means we don't know whether the broker got it.
    // Ask, using our clientOrderId. Only if the broker has never heard of it
    // do we call the order FAILED.
    if ([ERROR_CODE.TIMEOUT, ERROR_CODE.NETWORK_FAILURE].includes(err.code)) {
      const recovered = await _reconcileAfterAmbiguity({ userId, broker, connection, clientOrderId, requestId, order });
      if (recovered) return recovered;
    }

    const terminal = err.code === ERROR_CODE.BROKER_REJECTED ? ORDER_STATUS.REJECTED : ORDER_STATUS.FAILED;
    order = await transition(order, terminal, {
      statusMessage: err.message,
      error: { code: err.code, message: err.message },
      response: { success: false, orderId: null, status: terminal, message: err.message },
      requestId,
      source: UPDATE_SOURCE.API,
      actor: 'BROKER',
      extra: { attempts: (order.attempts || 0) + 1 },
    });

    audit.recordError(err, { userId, broker, operation: 'placeOrder', requestId, clientOrderId, context: { request } });
    _pushToClient(userId, order);
    throw err;
  }
}

/**
 * After a timeout, ask the broker whether it actually received our order.
 * @returns {Promise<object|null>} the ack if the order exists at the broker
 */
async function _reconcileAfterAmbiguity({ userId, broker, connection, clientOrderId, requestId, order }) {
  try {
    const rows = await router.queries.orders({ userId, broker, connection, requestId }, { clientOrderId });
    const found = (rows || []).find((r) => r && (r.clientOrderId === clientOrderId || r.orderId));
    if (!found) return null;

    const updated = await transition(order, found.status || ORDER_STATUS.BROKER_ACCEPTED, {
      brokerOrderId: found.orderId,
      exchangeOrderId: found.exchangeOrderId,
      statusMessage: 'Recovered after a network timeout — the broker did receive this order.',
      response: { success: true, orderId: found.orderId, status: found.status, message: 'Order confirmed at broker' },
      filledQty: found.filledQty,
      pendingQty: found.pendingQty,
      averagePrice: found.averagePrice,
      requestId,
      source: UPDATE_SOURCE.POLL,
      actor: 'SYSTEM',
    });

    audit.log({
      userId, broker, stage: STAGE.SYNC, action: 'placeOrder:reconciled', requestId, clientOrderId,
      brokerOrderId: found.orderId, level: 'warn',
      message: 'Order timed out locally but exists at the broker — no duplicate placed.',
    });

    _pushToClient(userId, updated);
    return {
      success: true, broker, orderId: found.orderId, clientOrderId,
      status: updated.status, message: 'Order confirmed with the broker after a timeout.',
      timestamp: new Date().toISOString(), reconciled: true,
    };
  } catch (e) {
    audit.log({
      userId, broker, stage: STAGE.SYNC, action: 'placeOrder:reconcileFailed', requestId, clientOrderId,
      level: 'warn', message: `Could not reconcile after timeout: ${e.message}`,
    });
    return null;
  }
}

// ─── COMMAND: modify ─────────────────────────────────────────────────
async function modifyOrder(ctx, input) {
  const { userId, requestId } = ctx;
  const order = await idempotency.findOwned(userId, input.clientOrderId);

  if (isTerminal(order.status)) {
    throw new BrokerError(ERROR_CODE.BROKER_REJECTED, `This order is already ${order.status.toLowerCase()} and cannot be modified.`, { broker: order.broker });
  }
  if (!order.brokerOrderId) {
    throw new BrokerError(ERROR_CODE.ORDER_NOT_FOUND, 'This order has no broker reference yet — wait for it to be accepted.', { broker: order.broker });
  }

  const connection = await router.resolve({ userId, broker: order.broker });
  const changes = {
    qty: input.qty != null ? Number(input.qty) : undefined,
    price: input.price != null ? Number(input.price) : undefined,
    triggerPrice: input.triggerPrice != null ? Number(input.triggerPrice) : undefined,
    orderType: input.orderType || undefined,
    validity: input.validity || undefined,
    disclosedQty: input.disclosedQty != null ? Number(input.disclosedQty) : undefined,
  };
  if (Object.values(changes).every((v) => v === undefined)) {
    throw BrokerError.validation('Nothing to modify — provide at least one field.', null, order.broker);
  }
  if (changes.qty != null && (!Number.isFinite(changes.qty) || changes.qty <= 0)) {
    throw BrokerError.validation('qty must be a positive whole number', null, order.broker);
  }

  audit.log({
    userId, broker: order.broker, stage: STAGE.REQUEST, action: 'modifyOrder', requestId,
    clientOrderId: order.clientOrderId, brokerOrderId: order.brokerOrderId, payload: { changes },
  });

  try {
    const ack = await router.commands.modifyOrder(
      { userId, broker: order.broker, connection, requestId },
      { ...changes, orderId: order.brokerOrderId, clientOrderId: order.clientOrderId }
    );

    await OrderSync.updateOne({ _id: order._id }, {
      $set: {
        ...(changes.qty != null ? { 'request.qty': changes.qty } : {}),
        ...(changes.price != null ? { 'request.price': changes.price } : {}),
        ...(changes.triggerPrice != null ? { 'request.triggerPrice': changes.triggerPrice } : {}),
        ...(changes.orderType ? { 'request.orderType': changes.orderType } : {}),
        ...(changes.validity ? { 'request.validity': changes.validity } : {}),
        statusMessage: ack.message,
      },
      $push: { revisions: { action: 'MODIFY', at: new Date(), changes, result: ack.status } },
    });

    audit.transition({
      clientOrderId: order.clientOrderId, orderSyncId: order._id, userId, broker: order.broker,
      brokerOrderId: order.brokerOrderId, fromStatus: order.status, toStatus: order.status,
      source: UPDATE_SOURCE.API, actor: ctx.actor || 'USER', message: 'Order modified', snapshot: changes, requestId,
    });

    await cache.invalidateUser(userId, order.broker);
    const fresh = await OrderSync.findById(order._id);
    _pushToClient(userId, fresh);
    return { ...ack, clientOrderId: order.clientOrderId };
  } catch (rawErr) {
    const err = BrokerError.from(rawErr, order.broker);
    audit.recordError(err, { userId, broker: order.broker, operation: 'modifyOrder', requestId, clientOrderId: order.clientOrderId });
    throw err;
  }
}

// ─── COMMAND: cancel ─────────────────────────────────────────────────
async function cancelOrder(ctx, input) {
  const { userId, requestId } = ctx;
  const order = await idempotency.findOwned(userId, input.clientOrderId);

  // Cancelling an already-cancelled order is a no-op, not an error: the user
  // tapped twice, or a fill raced the cancel.
  if (order.status === ORDER_STATUS.CANCELLED) {
    return {
      success: true, broker: order.broker, orderId: order.brokerOrderId,
      clientOrderId: order.clientOrderId, status: order.status,
      message: 'Order was already cancelled.', timestamp: new Date().toISOString(), duplicate: true,
    };
  }
  if (isTerminal(order.status)) {
    throw new BrokerError(ERROR_CODE.BROKER_REJECTED, `This order is already ${order.status.toLowerCase()} and cannot be cancelled.`, { broker: order.broker });
  }
  if (!order.brokerOrderId) {
    throw new BrokerError(ERROR_CODE.ORDER_NOT_FOUND, 'This order has no broker reference yet.', { broker: order.broker });
  }

  const connection = await router.resolve({ userId, broker: order.broker });
  audit.log({
    userId, broker: order.broker, stage: STAGE.REQUEST, action: 'cancelOrder', requestId,
    clientOrderId: order.clientOrderId, brokerOrderId: order.brokerOrderId,
  });

  try {
    const ack = await router.commands.cancelOrder(
      { userId, broker: order.broker, connection, requestId, priority: PRIORITY.HIGH },
      { orderId: order.brokerOrderId, clientOrderId: order.clientOrderId }
    );

    const updated = await transition(order, ack.status || ORDER_STATUS.CANCELLED, {
      statusMessage: ack.message,
      response: { success: true, orderId: order.brokerOrderId, status: ack.status, message: ack.message },
      requestId, source: UPDATE_SOURCE.API, actor: ctx.actor || 'USER',
    });
    await OrderSync.updateOne({ _id: order._id }, {
      $push: { revisions: { action: 'CANCEL', at: new Date(), changes: null, result: ack.status } },
    });

    await cache.invalidateUser(userId, order.broker);
    _pushToClient(userId, updated);
    return { ...ack, clientOrderId: order.clientOrderId };
  } catch (rawErr) {
    const err = BrokerError.from(rawErr, order.broker);
    audit.recordError(err, { userId, broker: order.broker, operation: 'cancelOrder', requestId, clientOrderId: order.clientOrderId });
    throw err;
  }
}

// ─── COMMAND: close position ─────────────────────────────────────────
/**
 * Flatten an open broker position.
 *
 * Three outcomes, chosen by what the broker AND the venue actually are:
 *
 *   Close by id — the position is an object with its own id and the account
 *     may hedge (every MT4/MT5 account runs ACCOUNT_MARGIN_MODE_RETAIL_HEDGING).
 *     Sending the opposite market order there does NOT net the position off; it
 *     opens a SECOND one beside it, so the user ends up doubly exposed and
 *     doubly margined while the screen still shows something open. Brokers that
 *     can close by id declare CAPABILITY.CLOSE_POSITION.
 *
 *   Opposite market order — only where the venue genuinely NETS (Indian
 *     exchange segments, crypto spot): there a "position" is merely the net of
 *     the day's trades and has no id to close, so the opposite order IS the
 *     close. It goes through the ordinary order path so it lands in OrderSync
 *     like any other trade.
 *
 *   Refuse — everything else, and this is the point of the function. Being
 *     unable to do the safe thing is not permission to do the unsafe thing. A
 *     forex/CFD venue that declares no CLOSE_POSITION (IG and OANDA today) has
 *     neither a safe close nor a netting guarantee, so the honest answer is to
 *     send nothing and say so. Same when a broker that DOES close by id hands
 *     back a position without one, and same when a netting venue hands back one
 *     with no readable side — guessing the side sends the SAME side again.
 *
 * The broker's own position list is re-read first, forced past the cache: the
 * side, the quantity and the venue all come from the broker, never from
 * whatever the screen was showing when the button was pressed.
 *
 * @param {object} ctx { userId, requestId, actor? }
 * @param {object} input { broker?, positionId?, symbol?, exchange?, qty? }
 */
/**
 * The open position(s) an intended close could mean. Pure — exported for tests.
 *
 * Narrowed, not "first match".
 *
 * `securityId` identifies a position only where a position is an object with
 * an id — an MT ticket. On an Indian broker it is the INSTRUMENT TOKEN, the
 * same value on the MIS leg and the CNC leg of one symbol, and on both sides
 * of a hedge. Matching on it alone there picks whichever row the broker
 * happened to list first and squares off a position the trader never chose:
 * an intraday close that flattens a delivery holding instead.
 *
 * `exchange` was being passed in by the controller and dropped on the floor,
 * so NSE and NFO rows on the same symbol string could cross-match too.
 *
 * Each filter is only APPLIED when it leaves something behind. A broker that
 * reports no product, or reports it differently from the row the screen was
 * built from, must not turn a close into "position not found".
 *
 * Returns EVERY match: more than one means the caller cannot safely guess.
 */
function _selectLeg(positions, input = {}) {
  const up = (v) => (v == null ? null : String(v).toUpperCase());
  const wantId = input.positionId ? String(input.positionId) : null;
  const wantSym = up(input.symbol);

  const narrow = (rows, want, read) => {
    if (!want) return rows;
    const hit = rows.filter((r) => read(r) === want);
    return hit.length ? hit : rows;
  };

  let rows = (positions || []).filter((r) => Number(r.qty) !== 0);
  rows = wantId
    ? rows.filter((r) => String(r.securityId) === wantId)
    : rows.filter((r) => !!wantSym && up(r.symbol) === wantSym);
  rows = narrow(rows, up(input.exchange), (r) => up(r.exchange));
  rows = narrow(rows, up(input.product || input.productType), (r) => up(r.product));
  return rows;
}

async function closePosition(ctx, input) {
  const { userId, requestId } = ctx;
  // Lazily required: brokerPortfolio requires this module back for allOrders.
  const portfolio = require('./brokerPortfolio.service');

  const connection = await router.resolve({ userId, broker: input.broker });
  const broker = connection.broker;

  const descriptor = registry.get(broker);
  const brokerName = descriptor.name || broker;

  const { positions } = await portfolio.positions({ userId, broker, requestId, force: true });
  const candidates = _selectLeg(positions, input);

  // Still more than one and nothing left to tell them apart. Refusing is the
  // only safe answer: closing an arbitrary leg moves real money on a position
  // the trader did not select, and there is no undo for that.
  if (candidates.length > 1) {
    const legs = candidates
      .map((r) => `${r.side} ${Math.abs(Number(r.qty))} ${r.symbol}${r.product ? ` (${r.product})` : ''}`)
      .join(', ');
    throw new BrokerError(
      ERROR_CODE.VALIDATION_ERROR,
      `${input.symbol || 'This symbol'} has more than one open position at your broker — ${legs}. `
      + 'Nothing was sent, because closing the wrong one cannot be undone. Refresh the position list and '
      + `close the specific row, or close it in your ${brokerName} platform.`,
      { broker, details: { symbol: input.symbol || null, candidates: candidates.length } }
    );
  }

  const pos = candidates[0];
  if (!pos) {
    throw new BrokerError(
      ERROR_CODE.ORDER_NOT_FOUND,
      `No open ${broker} position found to close${wantSym ? ` for ${wantSym}` : ''}. It may already be closed.`,
      { broker }
    );
  }

  const qty = Math.min(Math.abs(Number(input.qty) || Infinity), Math.abs(Number(pos.qty)));
  // Opt-IN, unlike most capabilities: closing by id only means anything where
  // a position is an object with an id. Everything else nets, and must not be
  // guessed into this branch.
  const canCloseById = !!(descriptor.capabilities && descriptor.capabilities[CAPABILITY.CLOSE_POSITION] === true);

  audit.log({
    userId, broker, stage: STAGE.REQUEST, action: 'closePosition', requestId,
    message: `close ${qty} ${pos.symbol}`,
    payload: { positionId: pos.securityId, symbol: pos.symbol, side: pos.side, qty },
  });

  if (canCloseById) {
    // A broker that closes by id describes a venue where a position IS an
    // object — and on a hedging account several of them sit on one symbol. A
    // row that arrives without an id means we cannot say WHICH position this
    // is, so the side and quantity read off it are not trustworthy either.
    // Falling through to the opposite market order here would be the worst
    // branch available: the unsafe close, on the one venue that doubles it.
    if (!pos.securityId) {
      const err = new BrokerError(
        ERROR_CODE.UNSUPPORTED_OPERATION,
        `${brokerName} returned no position id for ${pos.symbol}, and a ${brokerName} position can only be closed by `
        + `its id — the opposite market order would open a SECOND position instead of closing this one. Nothing was `
        + `sent. Refresh the position list and try again, or close it in your ${brokerName} platform.`,
        { broker, details: { symbol: pos.symbol, capability: CAPABILITY.CLOSE_POSITION } }
      );
      audit.recordError(err, { userId, broker, operation: 'closePosition', requestId, context: { symbol: pos.symbol, qty } });
      throw err;
    }
    try {
      const ack = await router.commands.closePosition(
        { userId, broker, connection, requestId, priority: PRIORITY.HIGH },
        { positionId: pos.securityId, qty: qty < Math.abs(Number(pos.qty)) ? qty : undefined }
      );
      await cache.invalidateUser(userId, broker);
      audit.log({
        userId, broker, stage: STAGE.RESPONSE, action: 'closePosition', requestId,
        success: true, message: `Closed ${pos.symbol}`,
      });
      return { ...ack, broker, symbol: pos.symbol, closedQty: qty };
    } catch (rawErr) {
      const err = BrokerError.from(rawErr, broker);
      audit.recordError(err, { userId, broker, operation: 'closePosition', requestId });
      throw err;
    }
  }

  // Netting venue: the opposite market order is the close. Routed through the
  // normal path so it is validated, margin-checked and recorded exactly like a
  // user-placed order — a close is a trade, not a side channel.
  //
  // Gated on the VENUE, never on the mere absence of a capability flag. "This
  // broker declares no CLOSE_POSITION" says nothing about whether it nets: IG
  // and OANDA declare none today and both can hold a long and a short on the
  // same instrument at once, so the opposite order there doubles the position
  // rather than closing it. That is the exact failure CAPABILITY.CLOSE_POSITION
  // exists to prevent, so reading its absence as consent inverted it.
  //
  // Read off the BROKER's own position row, never off `input.exchange`: that
  // one comes from the browser, and a caller able to name the venue could claim
  // "NSE" for a hedging forex position and talk this gate into opening the very
  // branch it exists to close. venueMarketOf falls back to the broker's
  // registered market and returns null when even that cannot decide.
  const market = venueMarketOf(pos.exchange, broker);
  if (!NETTING_MARKETS.has(market)) {
    const err = new BrokerError(
      ERROR_CODE.UNSUPPORTED_OPERATION,
      market
        ? `${brokerName} positions cannot be closed from here: ${market} does not net, so the opposite market order `
          + `would open a SECOND position instead of closing this one. Nothing was sent — close it in your `
          + `${brokerName} platform.`
        : `${brokerName} positions cannot be closed from here: this platform cannot establish whether ${brokerName} `
          + `nets an opposite order or hedges it, and guessing wrong opens a SECOND position. Nothing was sent — `
          + `close it in your ${brokerName} platform.`,
      {
        broker,
        details: { symbol: pos.symbol, exchange: pos.exchange || null, market, nettingMarkets: [...NETTING_MARKETS] },
      }
    );
    audit.recordError(err, { userId, broker, operation: 'closePosition', requestId, context: { symbol: pos.symbol, qty } });
    throw err;
  }

  // The venue, not the broker's default market, decides the Indian/OTC split —
  // same source of truth the netting check just used, so the two cannot drift.
  const isIndian = market === MARKET.INDIAN;

  // The side is READ, never defaulted. On a netting venue the opposite order IS
  // the close, so a row whose side we cannot read would be closed by guessing,
  // and half of those guesses send the SAME side again and double the position.
  // A normalized position reports BUY or SELL whenever its qty is non-zero, so
  // anything else here means the row is not describing an open position at all.
  if (pos.side !== ORDER_SIDE.BUY && pos.side !== ORDER_SIDE.SELL) {
    const err = new BrokerError(
      ERROR_CODE.UNSUPPORTED_OPERATION,
      `${brokerName} reported no direction for the open ${pos.symbol} position, so this platform cannot tell which `
      + `way to trade to close it — and guessing wrong would DOUBLE the position instead of flattening it. Nothing `
      + `was sent. Refresh the position list and try again, or close it in your ${brokerName} platform.`,
      { broker, details: { symbol: pos.symbol, side: pos.side || null, qty } }
    );
    audit.recordError(err, { userId, broker, operation: 'closePosition', requestId, context: { symbol: pos.symbol, qty } });
    throw err;
  }

  return placeOrder({ ...ctx, actor: ctx.actor || 'USER' }, {
    broker,
    symbol: pos.symbol,
    // The position's OWN segment wins over the caller's: RELIANCE trades on NSE
    // and BSE both, so honouring a request that named the other segment would
    // open a NEW position there and leave this one open.
    exchange: isIndian ? (pos.exchange || input.exchange) : undefined,
    side: pos.side === ORDER_SIDE.BUY ? ORDER_SIDE.SELL : ORDER_SIDE.BUY,
    qty,
    orderType: ORDER_TYPE.MARKET,
    // MIS/CNC only means anything on an exchange; sending the position's
    // "FOREX"/"CRYPTO" product here would fail validation for no reason.
    productType: isIndian ? (pos.product || undefined) : undefined,
    tag: 'close',
  });
}

// ─── Inbound updates (websocket / polling) ───────────────────────────
/**
 * Apply a broker-originated order update to our system of record.
 * Matched by clientOrderId when the broker echoes it, else by brokerOrderId.
 *
 * @param {object} p { userId, broker, update (normalize.order), source }
 * @returns {Promise<object|null>} the client-facing order view
 */
async function applyBrokerUpdate({ userId, broker, update, source = UPDATE_SOURCE.WEBSOCKET }) {
  if (!update) return null;

  const query = update.clientOrderId
    ? { clientOrderId: update.clientOrderId }
    : { userId, broker, brokerOrderId: update.orderId };
  const order = await OrderSync.findOne(query);

  if (!order) {
    // An order placed outside our platform (Dhan app, another terminal). We do
    // NOT synthesize an OrderSync row for it — this collection records OUR
    // requests. It's still forwarded to the UI so the blotter stays complete.
    audit.log({
      userId, broker, stage: STAGE.WEBSOCKET, action: 'orderUpdate:external', level: 'debug',
      brokerOrderId: update.orderId, message: 'Update for an order not placed through this platform',
    });
    return { ...update, external: true };
  }
  if (String(order.userId) !== String(userId)) return null; // defensive

  const updated = await transition(order, update.status, {
    brokerOrderId: update.orderId || order.brokerOrderId,
    exchangeOrderId: update.exchangeOrderId,
    statusMessage: update.statusMessage,
    filledQty: update.filledQty,
    pendingQty: update.pendingQty,
    averagePrice: update.averagePrice,
    source,
    actor: 'BROKER',
    extra: { lastSyncedAt: new Date() },
  });

  if (TERMINAL_STATUSES.includes(update.status)) {
    await cache.invalidateUser(userId, broker);
  }
  return updated.toClientJSON ? updated.toClientJSON() : updated;
}

/** Push an order update on the user's private WebSocket channel. */
function _pushToClient(userId, order) {
  if (!order) return;
  try {
    const manager = require('../../brokers/BrokerManager');
    manager.publishOrder(String(userId), order.toClientJSON ? order.toClientJSON() : order);
  } catch (_) { /* the REST response already carries the truth */ }
}

/** Our own order records (fast, no broker call). */
async function listLocalOrders({ userId, broker, status, symbol, limit = 100, skip = 0 }) {
  const q = { userId };
  if (broker) q.broker = String(broker).toUpperCase();
  if (status) q.status = Array.isArray(status) ? { $in: status } : status;
  if (symbol) q['request.symbol'] = String(symbol).toUpperCase();

  const [rows, total] = await Promise.all([
    OrderSync.find(q).sort({ createdAt: -1 }).skip(Number(skip) || 0).limit(Math.min(Number(limit) || 100, 500)),
    OrderSync.countDocuments(q),
  ]);
  return { total, orders: rows.map((r) => r.toClientJSON()) };
}

module.exports = {
  placeOrder,
  modifyOrder,
  cancelOrder,
  closePosition,
  _selectLeg, // exported for tests
  applyBrokerUpdate,
  listLocalOrders,
  validateOrder,
  transition,
  _marketOf: marketOf, // internal — exposed so tests can pin the INDIAN/OTC split
};
