/**
 * AliceBlueAdapter — implements BrokerAdapter for the Alice Blue ANT API v2.
 *
 * Every ANT call is a POST, including reads, and place-order takes an array
 * (Alice Blue supports basket placement) — a single order is a one-element
 * array whose ack comes back as a one-element array too.
 */
const BrokerAdapter = require('../base/BrokerAdapter');
const AliceBlueHttpClient = require('./AliceBlueHttpClient');
const config = require('./config');
const mappers = require('./mappers');
const resolver = require('./SymbolResolver');
const normalize = require('../base/normalize');
const { indianMarketStatus } = require('../base/indianMarketStatus');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const { CAPABILITY, ORDER_STATUS } = require('../constants');

const BROKER = 'ALICE_BLUE';

class AliceBlueAdapter extends BrokerAdapter {
  constructor(ctx = {}) {
    super({ ...ctx, broker: BROKER });
    this.http = new AliceBlueHttpClient({
      credentials: this.credentials,
      userId: this.userId,
      requestId: ctx.requestId,
      logger: this.logger,
    });
  }

  capabilities() {
    return {
      [CAPABILITY.PLACE_ORDER]: true, [CAPABILITY.MODIFY_ORDER]: true, [CAPABILITY.CANCEL_ORDER]: true,
      [CAPABILITY.POSITIONS]: true, [CAPABILITY.HOLDINGS]: true, [CAPABILITY.FUNDS]: true,
      [CAPABILITY.ORDERS]: true, [CAPABILITY.HISTORY]: true, [CAPABILITY.QUOTES]: true, [CAPABILITY.MARKET_STATUS]: true,
      [CAPABILITY.ORDER_STREAM]: false, [CAPABILITY.TICK_STREAM]: false, [CAPABILITY.OAUTH]: false,
    };
  }

  async connect() { await this.funds(); this._connected = true; return { connected: true, broker: BROKER }; }
  async disconnect() { this._connected = false; }

  // ─── Commands ──────────────────────────────────────────────────────
  async placeOrder(req) {
    const { symbolId, tradingSymbol } = await resolver.resolve({ symbol: req.symbol, exchange: req.exchange });
    const body = mappers.toPlaceOrderBody(req, { symbolId, tradingSymbol });
    const data = await this.http.request(config.ENDPOINTS.PLACE_ORDER, {
      body, category: 'order', operation: 'placeOrder', clientOrderId: req.clientOrderId,
    });
    const row = Array.isArray(data) ? data[0] : data;
    const orderId = row && (row.NOrdNo || row.nestOrderNumber);
    if (!orderId) {
      throw new BrokerError(ERROR_CODE.BROKER_REJECTED, 'Alice Blue did not return an order id.', { broker: BROKER });
    }
    return normalize.orderAck({
      success: true, broker: BROKER, orderId, clientOrderId: req.clientOrderId,
      status: ORDER_STATUS.BROKER_ACCEPTED, message: 'Order submitted to Alice Blue', raw: data,
    });
  }

  /**
   * Alice Blue replaces an order outright rather than patching it, so a modify
   * must carry the FULL target state. Anything the caller left out is filled in
   * from the live order book — otherwise an amend that only changes the price
   * would silently reset the quantity and product to defaults.
   */
  async modifyOrder(req) {
    if (!req.orderId) throw BrokerError.validation('orderId is required.', null, BROKER);
    const existing = (await this.orders({ orderId: req.orderId }))[0];
    if (!existing) {
      throw new BrokerError(ERROR_CODE.ORDER_NOT_FOUND, `Order ${req.orderId} was not found in the Alice Blue order book.`, { broker: BROKER });
    }
    const symbol = req.symbol || existing.symbol;
    const exchange = req.exchange || existing.exchange;
    const { symbolId, tradingSymbol } = await resolver.resolve({ symbol: String(symbol).replace(/-EQ$/i, ''), exchange });

    const merged = {
      orderId: req.orderId,
      qty: req.qty != null ? req.qty : existing.qty,
      price: req.price != null ? req.price : existing.price,
      triggerPrice: req.triggerPrice != null ? req.triggerPrice : existing.triggerPrice,
      orderType: req.orderType || existing.orderType,
      validity: req.validity || existing.validity,
      filledQty: existing.filledQty,
    };
    const body = mappers.toModifyOrderBody(merged, {
      symbolId, tradingSymbol, exchange, productType: existing.productType,
    });
    const data = await this.http.request(config.ENDPOINTS.MODIFY_ORDER, {
      body, category: 'order', operation: 'modifyOrder', clientOrderId: req.clientOrderId,
    });
    return normalize.orderAck({
      success: true, broker: BROKER, orderId: (data && (data.NOrdNo || data.nestOrderNumber)) || req.orderId,
      clientOrderId: req.clientOrderId, status: ORDER_STATUS.EXCHANGE_ACCEPTED,
      message: 'Modification submitted', raw: data,
    });
  }

  async cancelOrder(req) {
    if (!req.orderId) throw BrokerError.validation('orderId is required.', null, BROKER);
    // Cancel needs the exchange too, so recover it from the order book when the
    // caller only has an id.
    let exchange = req.exchange;
    if (!exchange) {
      const existing = (await this.orders({ orderId: req.orderId }))[0];
      if (!existing) {
        throw new BrokerError(ERROR_CODE.ORDER_NOT_FOUND, `Order ${req.orderId} was not found in the Alice Blue order book.`, { broker: BROKER });
      }
      exchange = existing.exchange;
    }
    const data = await this.http.request(config.ENDPOINTS.CANCEL_ORDER, {
      body: { nestOrderNumber: String(req.orderId), exch: mappers.toExchange(exchange) },
      category: 'order', operation: 'cancelOrder', clientOrderId: req.clientOrderId,
    });
    return normalize.orderAck({
      success: true, broker: BROKER, orderId: (data && (data.NOrdNo || data.nestOrderNumber)) || req.orderId,
      clientOrderId: req.clientOrderId, status: ORDER_STATUS.CANCELLED,
      message: 'Cancellation submitted', raw: data,
    });
  }

  // ─── Queries ───────────────────────────────────────────────────────
  async orders(filter = {}) {
    const rows = await this.http.request(config.ENDPOINTS.ORDER_BOOK, {
      body: {}, category: 'nonTrading', operation: 'orders',
    });
    let list = (Array.isArray(rows) ? rows : []).map(mappers.toOrder).filter(Boolean);
    if (filter.orderId) list = list.filter((o) => String(o.orderId) === String(filter.orderId));
    if (filter.clientOrderId) list = list.filter((o) => o.clientOrderId === filter.clientOrderId);
    return list;
  }

  async positions() {
    const rows = await this.http.request(config.ENDPOINTS.POSITIONS, {
      // 'NET' is the carry-forward-inclusive view; 'DAY' would drop overnight
      // positions from the portfolio screen.
      body: { ret: 'NET' }, category: 'nonTrading', operation: 'positions',
    });
    return (Array.isArray(rows) ? rows : [])
      .map(mappers.toPosition).filter(Boolean).filter((p) => p.qty !== 0);
  }

  async holdings() {
    const res = await this.http.request(config.ENDPOINTS.HOLDINGS, {
      body: {}, category: 'nonTrading', operation: 'holdings',
    });
    const rows = Array.isArray(res) ? res : (res && res.HoldingVal) || [];
    return rows.map(mappers.toHolding).filter(Boolean).filter((h) => h.quantity > 0);
  }

  async funds() {
    const data = await this.http.request(config.ENDPOINTS.FUNDS, {
      body: {}, category: 'nonTrading', operation: 'funds',
    });
    return mappers.toFunds(data);
  }

  async history() {
    const rows = await this.http.request(config.ENDPOINTS.TRADE_BOOK, {
      body: {}, category: 'nonTrading', operation: 'trades',
    });
    return (Array.isArray(rows) ? rows : []).map(mappers.toTrade).filter(Boolean);
  }

  /**
   * ANT quotes one instrument per call. They run sequentially so the rate
   * limiter can meter them — a parallel burst across a watchlist is exactly
   * what trips the per-second ceiling. One bad symbol never fails the rest.
   */
  async quotes(instruments = []) {
    if (!Array.isArray(instruments) || !instruments.length) return [];
    const out = [];
    for (const inst of instruments) {
      try {
        const { symbolId, exchange } = await resolver.resolve(inst);
        const row = await this.http.request(config.ENDPOINTS.QUOTE, {
          body: { exch: mappers.toExchange(exchange), symbol: String(symbolId) },
          category: 'data', operation: 'quotes',
        });
        out.push(mappers.toQuote(Array.isArray(row) ? row[0] : row));
      } catch (err) {
        this.logger.warn('Alice Blue quote failed', { broker: BROKER, symbol: inst && inst.symbol, err });
      }
    }
    return out.filter(Boolean);
  }

  async marketStatus(exchange) { return indianMarketStatus(exchange); }
}

module.exports = AliceBlueAdapter;
