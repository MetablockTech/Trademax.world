/**
 * brokerExecution.service.js — the BROKER execution path (A-book, real exchange).
 *
 * Sibling of internalExecution.service (B-book) and lpExecution.service (LP
 * A-book). The order router / controller hands an Indian-market order here when
 * the user has a connected broker; this relays it to the user's OWN broker
 * account (Dhan → NSE/BSE) through the broker engine.
 *
 * CRITICAL — how this differs from the internal/LP paths:
 *   - Writes the UNIFIED `Order` model (system of record) — same collection the
 *     forex/crypto orders live in, so the SAME frontend/admin show both.
 *   - Does NOT touch the internal wallet, margin, or Position. The user's
 *     broker holds the funds/positions/PnL. (Non-negotiable rule #3.)
 *   - Reuses the already-built broker engine (BrokerRouter → queue → rate
 *     limiter → Dhan adapter, idempotency, audit, connection) — no Dhan-
 *     specific code leaks here.
 *
 * The record is the extended Order (broker, brokerOrderId, brokerStatus,
 * market, executionMode=A_BOOK). Idempotency uses Order.idempotencyKey — the
 * same caller-supplied key the internal path dedupes on, looked up per user.
 * The id that goes ON THE WIRE is separate: Order.brokerClientOrderId.
 */

const Order = require('../models/Order');
const connectionService = require('./broker/brokerConnection.service');
const idempotency = require('./broker/idempotency.service');
const audit = require('./broker/brokerAudit.service');
const cache = require('./broker/cache');
const router = require('../brokers/BrokerRouter');
const registry = require('../brokers/registry');
const marketClassifier = require('./marketClassifier.service');
const { BrokerError, ERROR_CODE } = require('../brokers/base/BrokerError');
// Kept namespaced: brokers/constants also exports ORDER_STATUS, which is a
// DIFFERENT enum from the config/constants one destructured below.
const { CAPABILITY, MARKET } = require('../brokers/constants');
const {
  ORDER_STATUS, EXECUTION_MODE, EXECUTION_SOURCE, ROUTING,
} = require('../config/constants');
const { sendSuccess } = require('../utils/errors');
const logger = require('../utils/logger');

const STAGE = audit.STAGE;

// ── Mapping: unified request → broker order params ───────────────────
// The frontend sends orderMode ('MARKET' | 'LIMIT') or a direct `type`
// (MARKET/LIMIT/STOP). For a REAL broker a LIMIT is a LIMIT and a STOP is a
// stop order — no internal bid/ask "limit-vs-stop" heuristic (that's an
// internal-engine concept). We map to the broker vocabulary (MARKET/LIMIT/
// SL/SL_M) here.
function _resolveBrokerOrder(body) {
  const mode = String(body.orderMode || body.type || 'MARKET').toUpperCase();
  const price = body.price != null && body.price !== '' ? Number(body.price) : null;
  const trigger = (body.triggerPrice ?? body.stopPrice);
  const triggerPrice = trigger != null && trigger !== '' ? Number(trigger) : null;

  if (mode === 'LIMIT') return { brokerType: 'LIMIT', internalType: 'LIMIT', price, triggerPrice: null };
  if (mode === 'SL' || (mode === 'STOP' && price != null)) return { brokerType: 'SL', internalType: 'STOP', price, triggerPrice };
  if (mode === 'SL_M' || mode === 'STOP') return { brokerType: 'SL_M', internalType: 'STOP', price: null, triggerPrice };
  return { brokerType: 'MARKET', internalType: 'MARKET', price: null, triggerPrice: null };
}

// A protective price (stopLoss / takeProfit) as a number, or null if the user
// didn't set one. Only a real positive price may travel to a broker: at MT a
// stop of 0 means "no stop", and a NaN reaches the wire as null — either would
// have us report a stop the position does not actually carry. A malformed value
// is therefore DROPPED here rather than forwarded, and because the same rule
// decides what we persist, the Order doc records exactly what was sent.
function _protectivePrice(v) {
  const n = v === '' ? NaN : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

// ── Descriptor lookups ───────────────────────────────────────────────
// Capabilities are read opt-IN here: an unregistered broker, or a descriptor
// that says nothing, answers NO. That is the opposite of BrokerRouter's own
// gate (which treats anything but an explicit `false` as supported), and it is
// deliberate — on this path a wrong "yes" puts a real position on a real,
// funded account with protection the broker never took, or flattens nothing
// while the trader believes they are out. Silence is not consent.
function _capability(broker, key) {
  try {
    const d = registry.get(broker);
    return !!(d.capabilities && d.capabilities[key] === true);
  } catch (_) {
    return false; // unknown code — the connection/dispatch below raises the precise error
  }
}

function _brokerName(broker) {
  try { return registry.get(broker).name || String(broker); } catch (_) { return String(broker); }
}

// Which market an order on this venue belongs to. `market` is the filter tag the
// admin views and the market-aware sweeps key off, so a WRONG tag is worse than
// an absent one: the position's own venue decides, the broker's declared markets
// are the fallback for venues that report no exchange, and an unrecognisable
// pair stays null rather than being guessed. Deliberately mirrors
// unifiedPortfolio._marketFor, so the Order row and the position DTO describing
// the same trade cannot disagree about what market it is.
function _marketFor(exchange, broker) {
  const byExchange = marketClassifier.classifyMarket({ exchange });
  if (byExchange) return byExchange;
  // MetaApi and the crypto adapters report the venue AS the market ('FOREX'/'CRYPTO').
  const venue = String(exchange || '').toUpperCase();
  if (MARKET[venue]) return venue;
  let declared = [];
  try { declared = registry.get(broker).markets || []; } catch (_) { /* not registered */ }
  return declared.length === 1 ? declared[0] : null;
}

// Venues where a "position" is only the NET of the day's trades, so an
// opposite-side MARKET order genuinely flattens it: the Indian exchange
// segments, and crypto spot (selling reduces the coin balance). Everything else
// is presumed NOT to net, because the failure mode is a doubled position rather
// than a refused click. FOREX/CFD is deliberately absent and provably belongs
// outside: MetaApi accounts run ACCOUNT_MARGIN_MODE_RETAIL_HEDGING, IG's
// place-order body sets `forceOpen: true` (which means "open a new deal, do not
// close an existing one"), and an OANDA sub-account may be hedging too. See
// squareOffPosition.
const NETTING_MARKETS = new Set([MARKET.INDIAN, MARKET.CRYPTO]);

// Broker product type → what we send to the broker (precise) + what we store
// on Order.productType (coarse enum DELIVERY/INTRADAY/NORMAL).
function _resolveProduct(body, instrument) {
  const raw = String(body.productType || '').toUpperCase();
  const isEquity = instrument.segment === 'EQ';
  const brokerProduct = ['INTRADAY', 'DELIVERY', 'MARGIN', 'MTF', 'CO', 'BO'].includes(raw)
    ? raw
    : (isEquity ? 'DELIVERY' : 'INTRADAY'); // F&O defaults to intraday-margin
  const internalProduct = brokerProduct === 'INTRADAY' ? 'INTRADAY'
    : brokerProduct === 'DELIVERY' ? 'DELIVERY' : 'NORMAL';
  return { brokerProduct, internalProduct };
}

// Broker normalized status (brokers/constants) → internal Order status enum
// (config/constants ORDER_STATUS: PENDING/PARTIALLY_FILLED/FILLED/CANCELLED/
// REJECTED). "Open at broker/exchange" collapses to PENDING; the RAW broker
// status is preserved separately on Order.brokerStatus.
function _mapToInternalStatus(brokerStatus) {
  switch (String(brokerStatus || '').toUpperCase()) {
    case 'FILLED': return ORDER_STATUS.FILLED;
    case 'PARTIALLY_FILLED': return ORDER_STATUS.PARTIALLY_FILLED;
    case 'CANCELLED': return ORDER_STATUS.CANCELLED;
    case 'REJECTED':
    case 'FAILED':
    case 'EXPIRED': return ORDER_STATUS.REJECTED;
    default: return ORDER_STATUS.PENDING; // CREATED/VALIDATED/QUEUED/BROKER_ACCEPTED/EXCHANGE_ACCEPTED
  }
}

/** Emit a normalized order event on the existing user WebSocket channel. */
function _emit(userId, action, order) {
  try {
    require('../websocket/server').notifyUser(String(userId), 'orders', {
      action,
      order: order.toObject ? order.toObject() : order,
      executionType: EXECUTION_MODE.A_BOOK,
      broker: order.broker,
    });
  } catch (_) { /* WS is best-effort — the REST response already carries truth */ }
}

/**
 * Place an Indian-market order through the user's broker.
 * Called by orderController.placeOrder when the execution path is BROKER.
 * Sends the HTTP response itself (mirrors the internal path's controller).
 *
 * @param {object} p { req, res, instrument, account, execPath }
 */
async function placeOrder({ req, res, instrument, account, execPath }) {
  const userId = String(req.userId);
  const broker = execPath.broker;
  const body = req.body || {};
  const requestId = req.id || null;

  // 1. Idempotency.
  //
  // Two different things were conflated here, and it made the whole feature
  // inert. The platform's `idempotencyKey` is a free-form client dedupe token
  // — OrderForm sends `${Date.now()}-${random}` and internal orders store it
  // verbatim. The broker's `clientOrderId` is a strict PX-YYYYMMDD-XXXXXXXX
  // that goes on the wire. Passing the first through the second's validator
  // threw VALIDATION_ERROR on EVERY destination='BROKER' order the web app
  // sent, so not one of them ever reached a broker.
  //
  // So the caller's key stays the dedupe authority, exactly as on the internal
  // path, and the wire id is minted separately. A retry finds the existing
  // Order and replays it, so the minted id never needs to be re-derived.
  const idempotencyKey = body.idempotencyKey || body.clientOrderId || null;
  if (idempotencyKey) {
    // Scoped by userId: the key is client-supplied, and an unscoped lookup
    // hands a guessed one another user's whole Order document back.
    const existing = await Order.findOne({ userId, idempotencyKey });
    if (existing) return sendSuccess(res, existing, 200);
  }
  const clientOrderId = idempotency.generateClientOrderId();

  // 2. Resolve the broker connection (throws NOT_CONNECTED/INVALID_TOKEN etc.
  //    as a normalized BrokerError → clean HTTP via the platform errorHandler).
  const connection = await connectionService.resolveForRequest(userId, broker);

  const { brokerType, internalType, price, triggerPrice } = _resolveBrokerOrder(body);
  const { brokerProduct, internalProduct } = _resolveProduct(body, instrument);
  // Same two fields the Trade page has always sent; on this path they used to be
  // read by nobody, so a trader set a stop, the order reached a real broker, and
  // no stop existed there.
  const stopLoss = _protectivePrice(body.stopLoss);
  const takeProfit = _protectivePrice(body.takeProfit);
  const side = body.side;
  const qty = Number(body.quantity);
  const exchange = instrument.exchange;

  // 2b. A stop we cannot transmit must never become an order.
  //
  // Only adapters that build stopLoss/takeProfit into their wire payload declare
  // PROTECTIVE_STOPS. Every Indian adapter (Dhan, Zerodha, Upstox, Fyers,
  // AngelOne, Groww, the Noren brokers, …) and every crypto adapter accepts the
  // request and drops both fields without a word. Placing anyway would leave the
  // trader holding a REAL, unprotected position while this Order row — and the
  // Stop Loss column that renders it — displayed a stop sitting at no broker.
  //
  // Neither half of the alternative is acceptable: placing WITHOUT the stop is a
  // different trade from the one that was asked for, and recording a stop that
  // was never sent is the precise bug this path exists to kill. So refuse, name
  // the broker, and place nothing. Nothing is persisted either — the Order doc
  // below is never reached, so there is no rejected row carrying a phantom stop.
  if ((stopLoss != null || takeProfit != null) && !_capability(broker, CAPABILITY.PROTECTIVE_STOPS)) {
    const both = stopLoss != null && takeProfit != null;
    const asked = both ? 'a stop loss and a target'
      : (stopLoss != null ? 'a stop loss' : 'a target');
    const err = new BrokerError(
      ERROR_CODE.UNSUPPORTED_OPERATION,
      `${_brokerName(broker)} cannot attach ${asked} to an order placed from here, so this order was NOT sent. `
      + `Place it without ${both ? 'them' : 'it'} and set ${both ? 'them' : 'it'} in your ${_brokerName(broker)} account.`,
      { broker, details: { capability: CAPABILITY.PROTECTIVE_STOPS, stopLoss, takeProfit } }
    );
    audit.recordError(err, { userId, broker, operation: 'placeOrder', requestId, clientOrderId });
    throw err;
  }

  // 3. Create the UNIFIED Order (system of record). NO internal margin/wallet.
  const order = await Order.create({
    userId,
    accountId: account._id,          // for grouping/ownership only — wallet untouched
    instrumentId: instrument._id,
    symbol: instrument.symbol,
    side,
    positionSide: side === 'BUY' ? 'LONG' : 'SHORT',
    type: internalType,
    quantity: String(qty),
    price: price != null ? String(price) : undefined,
    stopPrice: triggerPrice != null ? String(triggerPrice) : undefined,
    stopLoss: stopLoss != null ? String(stopLoss) : undefined,
    takeProfit: takeProfit != null ? String(takeProfit) : undefined,
    leverage: 1,
    productType: internalProduct,
    status: ORDER_STATUS.PENDING,
    // The caller's key for platform dedupe; the minted id for the wire. Storing
    // the wire id here instead meant a retry with the same client key found
    // nothing and placed a SECOND real order.
    idempotencyKey,
    brokerClientOrderId: clientOrderId,
    lockedMargin: '0',
    // ── broker execution metadata ──
    broker,
    market: execPath.market,
    executionMode: EXECUTION_MODE.A_BOOK,
    executionSource: EXECUTION_SOURCE.LP,
    routing: ROUTING.EXTERNAL,
    reconStatus: 'PENDING',
  });

  audit.log({
    userId, broker, stage: STAGE.REQUEST, action: 'placeOrder', requestId,
    clientOrderId, message: `${side} ${qty} ${instrument.symbol} (${exchange})`,
    // stopLoss/takeProfit are audited because they are the one part of the
    // request whose absence is invisible afterwards: a position with no stop
    // looks identical whether the trader never set one or we dropped it.
    payload: { request: { symbol: instrument.symbol, exchange, side, qty, brokerType, brokerProduct, stopLoss, takeProfit } },
  });

  // 4. Execute through the broker engine: BrokerRouter → queue → rate limiter
  //    → Dhan adapter. No retries on place (ambiguous timeouts are reconciled).
  const startedAt = Date.now();
  try {
    const ack = await router.commands.placeOrder(
      { userId, broker, connection, requestId, clientOrderId },
      {
        clientOrderId,
        symbol: instrument.symbol,
        exchange,
        securityId: instrument.instrumentToken || null, // adapter re-resolves if null
        side,
        qty,
        orderType: brokerType,
        productType: brokerProduct,
        price: price || 0,
        triggerPrice: triggerPrice || 0,
        // Omitted entirely when unset, and only ever present for a broker that
        // declares PROTECTIVE_STOPS (refused above otherwise) — so a stop this
        // Order records is a stop that actually went out on the wire.
        ...(stopLoss != null ? { stopLoss } : {}),
        ...(takeProfit != null ? { takeProfit } : {}),
        validity: String(body.validity || 'DAY').toUpperCase() === 'IOC' ? 'IOC' : 'DAY',
        amo: !!body.amo,
      }
    );

    order.brokerOrderId = ack.orderId || null;
    order.brokerStatus = ack.status || null;
    order.status = _mapToInternalStatus(ack.status);
    order.avgFillPrice = ack.averagePrice != null ? String(ack.averagePrice) : order.avgFillPrice;
    order.reconStatus = 'IN_SYNC';
    order.lastSyncAt = new Date();
    await order.save();

    await cache.invalidateUser(userId, broker).catch(() => {});
    audit.log({
      userId, broker, stage: STAGE.RESPONSE, action: 'placeOrder', requestId, clientOrderId,
      brokerOrderId: order.brokerOrderId, success: true, durationMs: Date.now() - startedAt,
      message: `Accepted by ${broker}`,
    });
    _emit(userId, 'created', order);
    return sendSuccess(res, order, 202);
  } catch (rawErr) {
    const err = BrokerError.from(rawErr, broker);

    // 5. Ambiguous failure → reconcile by clientOrderId before declaring failure.
    if ([ERROR_CODE.TIMEOUT, ERROR_CODE.NETWORK_FAILURE].includes(err.code)) {
      const recovered = await _reconcileAfterTimeout({ userId, broker, connection, clientOrderId, order, requestId });
      if (recovered) return sendSuccess(res, recovered, 202);
    }

    // 6. Terminal failure — mark the unified Order REJECTED (no wallet to unwind).
    order.status = ORDER_STATUS.REJECTED;
    order.brokerStatus = err.code;
    order.rejectionReason = err.message;
    order.reconStatus = 'UNKNOWN';
    await order.save().catch(() => {});
    audit.recordError(err, { userId, broker, operation: 'placeOrder', requestId, clientOrderId });
    _emit(userId, 'rejected', order);
    // Normalized BrokerError → platform errorHandler returns { code, message }.
    throw err;
  }
}

/**
 * After a network timeout we don't know if the broker got the order. Ask it
 * (Dhan indexes our clientOrderId as correlationId) before declaring failure,
 * so we never place a duplicate.
 */
async function _reconcileAfterTimeout({ userId, broker, connection, clientOrderId, order, requestId }) {
  try {
    const rows = await router.queries.orders({ userId, broker, connection, requestId }, { clientOrderId });
    const found = (rows || []).find((r) => r && (r.clientOrderId === clientOrderId || r.orderId));
    if (!found) return null;

    order.brokerOrderId = found.orderId || null;
    order.brokerStatus = found.status || null;
    order.status = _mapToInternalStatus(found.status);
    order.reconStatus = 'IN_SYNC';
    order.lastSyncAt = new Date();
    order.rejectionReason = null;
    await order.save();

    audit.log({
      userId, broker, stage: STAGE.SYNC, action: 'placeOrder:reconciled', level: 'warn',
      requestId, clientOrderId, brokerOrderId: order.brokerOrderId,
      message: 'Timed out locally but the order exists at the broker — no duplicate placed.',
    });
    _emit(userId, 'updated', order);
    return order;
  } catch (e) {
    logger.warn('[brokerExecution] reconcile-after-timeout failed', { userId, broker, clientOrderId, err: e });
    return null;
  }
}

/**
 * Square off (close) a broker position — placing an opposite-side MARKET order
 * for the live quantity. Called by orderController.closePosition when the
 * position id is a broker synthetic id (`broker:CODE:EXCHANGE:SYMBOL`), so the
 * SAME "close" button on every existing page works for broker positions.
 *
 * NETTING VENUES ONLY — and enforced below, not merely documented.
 *
 * An opposite MARKET order is a close only where a "position" is just the net
 * of the day's trades (Indian exchanges, crypto spot). On a HEDGING account it
 * is not: every MetaApi/MT5 account runs ACCOUNT_MARGIN_MODE_RETAIL_HEDGING,
 * where a SELL against an open BUY opens a SECOND position beside the first.
 * The trader ends up doubly exposed and doubly margined while the screen still
 * shows something open — the worst possible outcome of pressing "close".
 *
 * Brokers whose positions carry their own id declare CAPABILITY.CLOSE_POSITION,
 * and for those the correct entry point is
 * `services/broker/brokerOrder.service.closePosition` — it closes BY ID and
 * falls back to the opposite order only on netting venues.
 *
 * The guards below are hard refusals rather than a comment on purpose: the two
 * functions return different things (this one an Order doc, a close-by-id an
 * ack), so a call site cannot simply swap them, and the next person who reaches
 * for whichever function is nearer has to be stopped, not warned.
 *
 * @param {object} p { userId, broker, symbol, exchange, requestId }
 * @returns {Promise<object>} the created Order doc
 */
async function squareOffPosition({ userId, broker, symbol, exchange, requestId }) {
  const code = String(broker).toUpperCase();
  const sym = String(symbol).toUpperCase();

  // 0. Hedging guards — see the header. Both refuse BEFORE anything is fetched
  //    or sent, so a misrouted close costs a clear error and nothing else.

  // (a) The broker can close by position id, so it must: that is the only
  //     correct flatten on a hedging account.
  if (_capability(code, CAPABILITY.CLOSE_POSITION)) {
    throw new BrokerError(
      ERROR_CODE.UNSUPPORTED_OPERATION,
      `A ${_brokerName(code)} position has to be closed by its own position id — sending the opposite market order `
      + `would open a SECOND position on a hedging account instead of closing this one. Nothing was sent.`,
      { broker: code, details: { capability: CAPABILITY.CLOSE_POSITION, use: 'brokerOrder.service.closePosition' } }
    );
  }

  // (b) The broker CANNOT close by id and the venue does not net — the worst
  //     combination, because there is no safe close to fall back to and the
  //     opposite order would quietly double the exposure. IG is exactly this
  //     today (forceOpen: true, no closePosition in the adapter), so refusing is
  //     the only honest answer: say so and let the trader flatten in the
  //     broker's own platform rather than hand them two open deals.
  //     Skipped entirely for a code the registry doesn't know: the connection
  //     lookup further down raises the precise UNKNOWN_BROKER / NOT_CONNECTED
  //     error, which helps far more than "this venue does not net".
  const market = _marketFor(exchange, code);
  if (registry.has(code) && !NETTING_MARKETS.has(market)) {
    throw new BrokerError(
      ERROR_CODE.UNSUPPORTED_OPERATION,
      `Positions on ${_brokerName(code)} cannot be closed from here: the venue does not net, so the opposite market `
      + `order would open a second position rather than close this one. Nothing was sent — close it in your `
      + `${_brokerName(code)} platform.`,
      { broker: code, details: { market, nettingMarkets: [...NETTING_MARKETS] } }
    );
  }

  // 1. Find the LIVE broker position (source of truth for qty + side).
  const brokerPortfolio = require('./broker/brokerPortfolio.service');
  const { positions } = await brokerPortfolio.positions({ userId, broker: code, force: true });
  const pos = (positions || []).find((p) =>
    String(p.symbol).toUpperCase() === sym
    && (!exchange || String(p.exchange).toUpperCase() === String(exchange).toUpperCase())
    && Number(p.qty) !== 0);
  if (!pos) {
    throw new BrokerError(ERROR_CODE.ORDER_NOT_FOUND, `No open ${code} position for ${sym} to close.`, { broker: code });
  }

  const closeSide = pos.side === 'BUY' ? 'SELL' : 'BUY';
  const qty = Math.abs(Number(pos.qty));
  const posExchange = exchange || pos.exchange;

  const connection = await connectionService.resolveForRequest(userId, code);
  const clientOrderId = idempotency.generateClientOrderId();

  // Instrument/account are optional for broker orders (Order model conditional).
  const Instrument = require('../models/Instrument');
  const TradingAccount = require('../models/TradingAccount');
  const [instrument, account] = await Promise.all([
    Instrument.findOne({ symbol: sym, isActive: true }).select('_id instrumentToken').lean().catch(() => null),
    TradingAccount.findOne({ userId, isActive: true }).select('_id').lean().catch(() => null),
  ]);

  const order = await Order.create({
    userId,
    accountId: account ? account._id : undefined,
    instrumentId: instrument ? instrument._id : undefined,
    symbol: sym,
    side: closeSide,
    positionSide: pos.side === 'BUY' ? 'LONG' : 'SHORT', // the side being reduced
    type: 'MARKET',
    quantity: String(qty),
    leverage: 1,
    productType: pos.product === 'INTRADAY' ? 'INTRADAY' : (pos.product === 'DELIVERY' ? 'DELIVERY' : 'NORMAL'),
    status: ORDER_STATUS.PENDING,
    idempotencyKey: clientOrderId,
    brokerClientOrderId: clientOrderId,
    lockedMargin: '0',
    closeOnly: true,
    broker: code,
    // Derived, not hardcoded: 'INDIAN' was only ever true while Dhan was the
    // one broker, and this tag is what admin filters and market-aware sweeps
    // key off. Same derivation unifiedPortfolio uses for the position row this
    // close belongs to, so the two cannot disagree. Re-derived from the LIVE
    // position's exchange, which is more specific than the one parsed out of
    // the synthetic id (that one may be blank); the guard's `market` was only
    // ever a netting check, and falling back to it keeps a null out of the row.
    market: _marketFor(posExchange, code) || market,
    executionMode: EXECUTION_MODE.A_BOOK,
    executionSource: EXECUTION_SOURCE.LP,
    routing: ROUTING.EXTERNAL,
    reconStatus: 'PENDING',
  });

  try {
    const ack = await router.commands.placeOrder(
      { userId, broker: code, connection, requestId, clientOrderId },
      {
        clientOrderId, symbol: sym, exchange: posExchange,
        securityId: pos.securityId || (instrument && instrument.instrumentToken) || null,
        side: closeSide, qty, orderType: 'MARKET', productType: pos.product || 'INTRADAY',
        price: 0, triggerPrice: 0, validity: 'DAY',
      }
    );
    order.brokerOrderId = ack.orderId || null;
    order.brokerStatus = ack.status || null;
    order.status = _mapToInternalStatus(ack.status);
    order.reconStatus = 'IN_SYNC';
    order.lastSyncAt = new Date();
    await order.save();
    await cache.invalidateUser(userId, code).catch(() => {});
    _emit(userId, 'created', order);
    return order;
  } catch (rawErr) {
    const err = BrokerError.from(rawErr, code);
    order.status = ORDER_STATUS.REJECTED;
    order.brokerStatus = err.code;
    order.rejectionReason = err.message;
    order.reconStatus = 'UNKNOWN';
    await order.save().catch(() => {});
    audit.recordError(err, { userId, broker: code, operation: 'squareOff', requestId, clientOrderId });
    throw err;
  }
}

module.exports = { placeOrder, squareOffPosition, _mapToInternalStatus };
