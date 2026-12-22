const mongoose = require('mongoose');
const tenantScope = require('./plugins/tenantScope');
const { ORDER_SIDE, ORDER_TYPE, ORDER_STATUS, ROUTING, EXECUTION_SOURCE, EXECUTION_MODE, ROUTING_RESULT } = require('../config/constants');

const orderSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    // accountId / instrumentId are required for INTERNAL orders (forex/crypto/
    // internal-Indian) exactly as before. For BROKER orders (broker set) they
    // are optional — a broker order lives in the user's own broker account and
    // may reference an instrument that isn't in our internal catalogue. This
    // conditional keeps every existing order (broker=null) strictly required.
    accountId: { type: mongoose.Schema.Types.ObjectId, ref: 'TradingAccount', required: function () { return !this.broker; }, index: true },
    instrumentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Instrument', required: function () { return !this.broker; }, index: true },
    symbol: { type: String, required: true, index: true },

    side: { type: String, enum: Object.values(ORDER_SIDE), required: true },
    // Hedge-mode target. Tells the matching engine which side of the book
    // the resulting fill should land on (LONG vs SHORT). For opening orders
    // it's derived from `side` (BUY→LONG, SELL→SHORT). For close orders the
    // controller stamps it from the source Position so a SELL close-order
    // doesn't accidentally hit the SHORT position (which is the user's open
    // exposure on the same instrument).
    positionSide: { type: String, enum: ['LONG', 'SHORT'], default: null, index: true },
    // True means "this order can only reduce/close an existing position on
    // the matching positionSide — never open a new one". Used by the engine
    // to refuse opening a phantom position when the target side has nothing
    // to close (e.g. user cancels a SELL while the system queues a SELL
    // close-order). Distinct from `closeOnly` (legacy) only in semantics:
    // we still honour closeOnly for backward compatibility.
    reduceOnly: { type: Boolean, default: false },
    type: { type: String, enum: Object.values(ORDER_TYPE), required: true },

    quantity: { type: String, required: true }, // decimal as string
    filledQuantity: { type: String, default: '0' },

    price: String, // limit price
    stopPrice: String, // stop trigger
    avgFillPrice: String,

    stopLoss: String,
    takeProfit: String,

    leverage: { type: Number, default: 1 },
    // Indian cash-equity product type (DELIVERY / INTRADAY). NORMAL = n/a for
    // forex/crypto/F&O. Carried onto the Position at open.
    productType: { type: String, enum: ['DELIVERY', 'INTRADAY', 'NORMAL'], default: 'NORMAL' },

    status: { type: String, enum: Object.values(ORDER_STATUS), default: ORDER_STATUS.PENDING, index: true },
    // @deprecated — preserved for backward compat with existing reports.
    // New code should read `executionSource` instead.
    routing: { type: String, enum: Object.values(ROUTING), default: ROUTING.INTERNAL },
    // Set by orderRouter at the moment of routing. One of:
    //   INTERNAL         (B_BOOK account)
    //   LP               (A_BOOK account)
    //   HYBRID_INTERNAL  (HYBRID account, risk engine chose internal)
    //   HYBRID_LP        (HYBRID account, risk engine chose LP)
    executionSource: {
      type: String,
      enum: Object.values(EXECUTION_SOURCE),
      default: EXECUTION_SOURCE.INTERNAL,
      index: true,
    },
    // The execution MODE this order was routed under (what the admin/global
    // or per-user setting selected). For HYBRID this stays 'HYBRID' while
    // `routingResult` records what the risk engine actually chose.
    executionMode: {
      type: String,
      enum: Object.values(EXECUTION_MODE),
      default: EXECUTION_MODE.B_BOOK,
      index: true,
    },
    // The concrete venue the order executed on (INTERNAL_MATCHING|B_BOOK|A_BOOK).
    routingResult: {
      type: String,
      enum: [...Object.values(ROUTING_RESULT), null],
      default: null,
      index: true,
    },
    // LP audit trail — populated by lpExecution.service when the order
    // was routed A-book. Lets ops correlate an internal order id with
    // the upstream provider's order id during disputes/recon.
    lpProvider: { type: String, default: null },
    lpProviderOrderId: { type: String, default: null },

    // ─── Broker execution (Indian markets via Dhan/Upstox/… — A-book) ────
    // ADDITIVE + defaults: every existing forex/crypto order keeps these as
    // null and behaves exactly as before. Populated ONLY when an order is
    // routed to a user's own broker account (executionMode=A_BOOK, real
    // exchange). The user's broker holds the funds/positions — the internal
    // wallet is never touched for these orders.
    //   broker         — 'DHAN' | 'UPSTOX' | …  (null = internal execution)
    //   brokerOrderId  — the broker's order id (parallel to lpProviderOrderId)
    //   brokerStatus   — RAW broker status string (admin-only diagnostics;
    //                    the normalized platform status stays in `status`)
    //   market         — fast filter tag: 'INDIAN' | 'FOREX' | 'CRYPTO' | …
    //   reconStatus    — reconciliation state vs the broker order book
    //   lastSyncAt     — last time this order was reconciled with the broker
    broker: { type: String, default: null, index: true },
    brokerOrderId: { type: String, default: null, index: true },
    // The id WE sent the broker (PX-YYYYMMDD-XXXXXXXX), as opposed to
    // brokerOrderId which is the id the broker sent back. Kept apart from
    // `idempotencyKey` because that is a free-form CLIENT token: storing the
    // wire id there made a retry with the same client key match nothing and
    // place a second real order, and forcing the client token through the
    // wire-format validator rejected every broker order the web app sent.
    brokerClientOrderId: { type: String, default: null, index: true },
    brokerStatus: { type: String, default: null },
    market: { type: String, default: null, index: true },
    reconStatus: { type: String, enum: ['IN_SYNC', 'MISMATCH', 'PENDING', 'UNKNOWN', null], default: null },
    lastSyncAt: { type: Date, default: null },

    idempotencyKey: { type: String, unique: true, sparse: true },
    // Where the order came from. ALGO = placed through an Algorooms link
    // (middleware/auth stamps req.algo); externalRef is the engine's own tag
    // (its deployment id) so one strategy's orders can be found as a set.
    source: { type: String, enum: ['MANUAL', 'ALGO', 'DESK'], default: 'MANUAL', index: true },
    externalRef: { type: String, default: null, index: true },
    // DESK = placed by the dealing desk for the client (Orders Management →
    // New Trade, e.g. a phone order). Who placed it, and the desk's own note.
    // The client sees "Placed by: Desk"; the note stays with the desk.
    placedBy: {
      userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
      name: { type: String, default: null },
      role: { type: String, default: null },
    },
    deskNote: { type: String, default: null },
    // The client's network address and device id (X-Device-Id header) when
    // they placed it — Admin → Trading Rules → Same IP / device. Null for
    // desk, algo-worker and system orders.
    clientIp: { type: String, default: null },
    deviceId: { type: String, default: null },
    // Hidden from the client (history, Orders tab, reports, CSV) because the
    // closed trade it belongs to was deleted by the desk. Restorable; the
    // wallet never moved. See adminOrdersController.deleteTrade.
    deletedAt: { type: Date, default: null, index: true },
    deletedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    rejectionReason: String,
    // Why a PENDING order was cancelled by the system rather than the user —
    // e.g. INSTRUMENT_DISABLED. Kept separate from rejectionReason, which
    // describes an order that was never accepted in the first place.
    cancellationReason: { type: String, default: null },

    // Margin locked at order placement that is reserved on the wallet.
    // Released proportionally as the order cancels or fills into a position.
    lockedMargin: { type: String, default: '0' },
    // Set once the unfilled part's margin has been given back, so a retry or a
    // second terminal transition can't release the same money twice.
    marginReleased: { type: Boolean, default: false },

    filledAt: Date,
    cancelledAt: Date,

    // For STOP orders: timestamp at which lastPrice crossed stopPrice and the
    // worker submitted the order to the matching engine. Set once; non-null
    // means "this stop has fired". Original `type` stays as STOP for the audit
    // trail — the engine treats stop-with-no-price as MARKET, stop-with-price
    // as LIMIT (i.e., STOP-LIMIT semantics).
    triggeredAt: Date,
    triggeredPrice: String,

    // OCO (One-Cancels-Other): when one order in the group fills/cancels,
    // the linked order(s) are automatically cancelled by the worker.
    ocoGroupId: { type: String, index: true }, // shared id between linked orders

    // closeOnly: when true, the engine caps the closing qty at the current
    // open position size — preventing an unintended flip when a worker- or
    // controller-generated close order lags behind a concurrent reduction.
    closeOnly: { type: Boolean, default: false },

    // The price a FORCED close must book at, regardless of where the market has
    // moved by the time the order executes.
    //
    // A margin stop-out or zero-balance liquidation is decided from a snapshot
    // of the account: "at THIS mark price, equity is <= 0". Filling the closing
    // order at whatever `lastPrice` says a moment later means the booked result
    // no longer matches the figure that triggered it — the account can land
    // meaningfully in profit or in deeper loss, and neither is explainable to
    // the user ("my balance hit zero, so why is $50 left?"). Carrying the
    // deciding price on the order keeps the trigger and the booking identical.
    //
    // Set ONLY by the worker's forced closes — the liquidation sweeps, and the
    // SL/TP and trailing-stop sweeps (pinned to the mid they were judged on, so
    // the fill lands on that bid/ask). Deliberately NOT `price`: a MARKET
    // order's `price` is honoured on the B-book path but ignored on the
    // external path, so reusing it would work for some accounts and silently
    // not for others. Both paths honour this field.
    forcedFillPrice: { type: String, default: null },
  },
  { timestamps: true }
);

orderSchema.index({ accountId: 1, status: 1 });
orderSchema.index({ symbol: 1, status: 1, side: 1, price: 1 });

// Optimization indexes
orderSchema.index({ userId: 1, status: 1, createdAt: -1 });   // user's open orders
orderSchema.index({ userId: 1, createdAt: -1 });               // history pagination
orderSchema.index({ status: 1, type: 1 });                     // worker STOP triggers

// Tenant ownership: tenantId, stamping and (when enforced) read scoping.
orderSchema.plugin(tenantScope, { indexes: [{ createdAt: -1 }, { status: 1 }, { symbol: 1 }] });

module.exports = mongoose.model('Order', orderSchema);
