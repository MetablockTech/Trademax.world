/**
 * MetaApiAdapter — generic BrokerAdapter for ANY MT4/MT5 broker reached through
 * MetaApi (Pepperstone, Exness, IC Markets, XM, …). The broker code arrives via
 * `ctx.broker` (the descriptor forces it), so ONE class serves them all; per-
 * broker behaviour (symbol suffix, lot scaling, error labels) is derived from
 * that code.
 *
 * A-book: orders execute on the user's OWN MT account. Market orders fill
 * instantly, carrying their protective SL/TP into the trade request; a "limit"
 * places a pending order. "modify" adjusts SL/TP on an already-open position;
 * "cancel" cancels a pending order, falling back to closing an open position.
 * Streaming is deferred → the reconciliation sweep polls.
 *
 * The per-user handle is the MetaApi accountId (stored as accessToken /
 * brokerClientId by the auth provider). The MetaApi API token itself is a server
 * secret read from env inside MetaApiClient — never held here.
 */
const BrokerAdapter = require('../base/BrokerAdapter');
const { MetaApiClient } = require('./MetaApiClient');
const makeMappers = require('./mappers');
const config = require('./config');
const normalize = require('../base/normalize');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const { CAPABILITY, ORDER_STATUS, ORDER_SIDE, ORDER_TYPE } = require('../constants');

const num = normalize.coerce.num;

class MetaApiAdapter extends BrokerAdapter {
  constructor(ctx = {}) {
    super(ctx); // keep ctx.broker (PEPPERSTONE / EXNESS / …)
    // accountId travels as the stored credential (see MetaApiAuthProvider).
    this._accountId = this.credentials.brokerClientId || this.credentials.accessToken || null;
    this._client = new MetaApiClient(this.broker);
    this._m = makeMappers(config.suffixFor(this.broker));
    this._lots = config.lotsFor(this.broker);
  }

  capabilities() {
    return {
      [CAPABILITY.PLACE_ORDER]: true, [CAPABILITY.MODIFY_ORDER]: true, [CAPABILITY.CANCEL_ORDER]: true,
      [CAPABILITY.CLOSE_POSITION]: true,
      [CAPABILITY.POSITIONS]: true, [CAPABILITY.HOLDINGS]: false, [CAPABILITY.FUNDS]: true,
      [CAPABILITY.ORDERS]: true, [CAPABILITY.HISTORY]: true, [CAPABILITY.QUOTES]: true, [CAPABILITY.MARKET_STATUS]: true,
      // Streaming is env-gated (METAAPI_STREAMING) because it bills and costs
      // memory per connected user; the descriptor declares the same thing, so
      // a broker whose stream is off is never asked for one.
      [CAPABILITY.ORDER_STREAM]: config.streaming(), [CAPABILITY.TICK_STREAM]: false, [CAPABILITY.OAUTH]: false,
    };
  }

  _acc() {
    if (!this._accountId) throw BrokerError.notConnected(this.broker);
    return this._accountId;
  }

  async connect() { await this.funds(); this._connected = true; return { connected: true, broker: this.broker }; }
  async disconnect() { this._connected = false; }

  async placeOrder(req) {
    const acc = this._acc();
    const symbol = this._m.toMtSymbol(req.symbol);
    const volume = Math.abs(num(req.qty) * this._lots);
    if (!volume) throw new BrokerError(ERROR_CODE.QUANTITY_ERROR, 'Order volume (lots) must be greater than 0.', { broker: this.broker });
    // MetaApi rejects our raw id (it contains hyphens) and caps the field well
    // below 32 — the mapper owns both rules. See mappers.js#toMtClientId.
    const mtClientId = this._m.toMtClientId(req.clientOrderId);
    const opts = mtClientId ? { clientId: mtClientId } : undefined;
    const isBuy = req.side === ORDER_SIDE.BUY;
    const isLimit = req.orderType === ORDER_TYPE.LIMIT;
    // MARKET and LIMIT are the only ENTRY types mapped below. Without this guard
    // SL and SL_M fall through to the market branch and fill INSTANTLY — the user
    // asks for a stop-entry and gets a position at the current price, with no
    // error. Refuse loudly instead. (Unrelated to the protective SL/TP below:
    // that is a stop ON a position, not a stop as the way IN.)
    if (!isLimit && req.orderType !== ORDER_TYPE.MARKET) {
      throw BrokerError.unsupported(`${req.orderType} orders`, this.broker);
    }

    // The protective stop and target ride ALONG WITH the order rather than being
    // attached by a modify after the fill: MT validates them as part of the trade
    // request, so a stop it won't take rejects the ORDER instead of leaving a
    // live position with nothing protecting it.
    //
    // We deliberately do NOT check "a BUY's stop sits below entry" ourselves. A
    // market order has no entry price until it fills, so anything we compared
    // against would be a quote that is already stale by the time MT executes; and
    // MT also enforces a per-symbol stops/freeze level we cannot see, so a local
    // check would be blind in one direction and wrong in the other — rejecting
    // stops the broker would have accepted. MT's own check is authoritative,
    // runs atomically, and _TRADE_CODE_MAP turns its INVALID_STOPS verdict into a
    // PRICE_ERROR that names the reason. The user never ends up with an
    // unprotected position and no error.
    const { stopLoss, takeProfit } = req;

    let res;
    if (isLimit) {
      const price = num(req.price) || num(req.triggerPrice);
      if (!price) throw new BrokerError(ERROR_CODE.PRICE_ERROR, 'A limit order needs a price.', { broker: this.broker });
      res = isBuy
        ? await this._client.createLimitBuyOrder(acc, symbol, volume, price, stopLoss, takeProfit, opts)
        : await this._client.createLimitSellOrder(acc, symbol, volume, price, stopLoss, takeProfit, opts);
    } else {
      res = isBuy
        ? await this._client.createMarketBuyOrder(acc, symbol, volume, stopLoss, takeProfit, opts)
        : await this._client.createMarketSellOrder(acc, symbol, volume, stopLoss, takeProfit, opts);
    }

    const orderId = res && (res.orderId || res.positionId || res.id);
    const accepted = res && /DONE|PLACED|STARTED/i.test(String(res.stringCode || res.description || ''));
    if (!orderId && !accepted) {
      throw new BrokerError(ERROR_CODE.BROKER_REJECTED, (res && (res.message || res.stringCode)) || 'MetaApi did not accept the order.', { broker: this.broker });
    }
    return normalize.orderAck({
      success: true,
      broker: this.broker,
      orderId: orderId || res.positionId,
      clientOrderId: req.clientOrderId,
      status: isLimit ? ORDER_STATUS.EXCHANGE_ACCEPTED : ORDER_STATUS.FILLED,
      message: (res && res.message) || (isLimit ? 'Pending order placed' : 'Filled by broker'),
      raw: res,
    });
  }

  async modifyOrder(req) {
    if (!req.orderId) throw BrokerError.validation('orderId (position id) is required.', null, this.broker);
    const sl = num(req.stopLoss) || undefined;
    const tp = num(req.takeProfit) || undefined;
    const res = await this._client.modifyPosition(this._acc(), String(req.orderId), sl, tp);
    return normalize.orderAck({
      success: true, broker: this.broker, orderId: req.orderId, clientOrderId: req.clientOrderId,
      status: ORDER_STATUS.EXCHANGE_ACCEPTED, message: 'Position modified (SL/TP)', raw: res,
    });
  }

  /**
   * Close an open position outright. This is the ONLY correct way to flatten an
   * MT position: the account reports ACCOUNT_MARGIN_MODE_RETAIL_HEDGING, where
   * an opposite market order opens a second position alongside the first rather
   * than netting it off — the user would be left with two positions and twice
   * the margin, looking "closed" nowhere.
   */
  async closePosition(req) {
    if (!req.positionId) throw BrokerError.validation('positionId is required.', null, this.broker);
    const acc = this._acc();
    const id = String(req.positionId);
    // A partial close takes a volume; without one MetaApi closes the lot.
    const volume = Math.abs(num(req.qty) * this._lots) || undefined;
    const res = volume
      ? await this._client.closePositionPartially(acc, id, volume)
      : await this._client.closePosition(acc, id);
    return normalize.orderAck({
      success: true,
      broker: this.broker,
      orderId: (res && (res.orderId || res.positionId)) || id,
      clientOrderId: req.clientOrderId,
      status: ORDER_STATUS.FILLED,
      message: volume ? `Closed ${volume} of the position` : 'Position closed',
      raw: res,
    });
  }

  async cancelOrder(req) {
    if (!req.orderId) throw BrokerError.validation('orderId is required.', null, this.broker);
    const acc = this._acc();
    // A pending ORDER is cancelled; an open POSITION is closed. Try cancel, and
    // if the id is actually a position, fall back to closing it.
    let res;
    try {
      res = await this._client.cancelOrder(acc, String(req.orderId));
    } catch (_) {
      res = await this._client.closePosition(acc, String(req.orderId));
    }
    return normalize.orderAck({
      success: true, broker: this.broker, orderId: req.orderId, clientOrderId: req.clientOrderId,
      status: ORDER_STATUS.CANCELLED, message: 'Order cancelled / position closed', raw: res,
    });
  }

  async positions() {
    const rows = await this._client.positions(this._acc());
    return (rows || []).map(this._m.toPosition).filter(Boolean);
  }

  async holdings() { return []; } // forex/CFD has no demat holdings

  async funds() {
    const info = await this._client.accountInformation(this._acc());
    return this._m.toFunds(info);
  }

  async orders(filter = {}) {
    const rows = await this._client.orders(this._acc());
    let list = (rows || []).map(this._m.toOrder).filter(Boolean);
    if (filter.orderId) list = list.filter((o) => String(o.orderId) === String(filter.orderId));
    if (filter.clientOrderId) list = list.filter((o) => o.clientOrderId === filter.clientOrderId);
    return list;
  }

  async history(range = {}) {
    const end = range.to ? new Date(range.to) : new Date();
    const start = range.from ? new Date(range.from) : new Date(end.getTime() - 30 * 24 * 3600 * 1000);
    const rows = await this._client.historyDeals(this._acc(), start, end);
    return (rows || []).map(this._m.toTrade).filter(Boolean);
  }

  async quotes(instruments = []) {
    if (!Array.isArray(instruments) || !instruments.length) return [];
    const acc = this._acc();
    const out = [];
    for (const inst of instruments) {
      try {
        const price = await this._client.symbolPrice(acc, this._m.toMtSymbol(inst.symbol));
        const q = this._m.toQuote(price);
        if (q) out.push(q);
      } catch (_) { /* skip an unknown symbol rather than fail the whole batch */ }
    }
    return out;
  }

  // ─── Streaming ─────────────────────────────────────────────────────
  /**
   * Live terminal state. Carries positions and account information as well as
   * orders — on an MT account the P&L the user watches lives in the POSITION
   * list, not the order book, so an order-only stream would leave exactly the
   * number they were complaining about still polling.
   *
   * @param {(update: object) => void} handler normalize.order shapes
   * @param {object} [opts] { onStateChange, onAuthFailure, onPositions, onFunds }
   */
  async subscribeOrderUpdates(handler, opts = {}) {
    if (this._stream) return { stop: () => this._stream.stop() };
    const { MetaApiStream } = require('./MetaApiStream');
    const stream = new MetaApiStream({
      broker: this.broker,
      accountId: this._acc(),
      client: this._client,
      handlers: {
        onOrder: handler,
        onPositions: opts.onPositions,
        onFunds: opts.onFunds,
        onStateChange: opts.onStateChange,
        onAuthFailure: opts.onAuthFailure,
      },
    });
    // Only publish the handle after a successful start, so a failed handshake
    // leaves no half-live stream that health() would report as running.
    await stream.start();
    this._stream = stream;
    return {
      stop: async () => {
        const s = this._stream;
        this._stream = null;
        if (s) await s.stop();
      },
    };
  }

  health() {
    return {
      ...super.health(),
      streams: { terminal: this._stream ? this._stream.health() : { state: 'IDLE', connected: false } },
    };
  }

  async marketStatus() {
    // Forex trades 24×5 — reuse the platform's shared session calendar.
    const marketHours = require('../../services/marketHours');
    const session = marketHours.getCategorySession('FOREX');
    return [normalize.marketStatus({
      exchange: 'FOREX', state: session.state, isOpen: session.isOpen,
      opensAt: session.opensAt, closesAt: session.closesAt, reason: session.reason, timezone: 'UTC',
    })];
  }
}

module.exports = MetaApiAdapter;
