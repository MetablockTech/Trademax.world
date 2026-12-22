/**
 * MotilalAdapter — implements BrokerAdapter for the Motilal Oswal OpenAPI.
 *
 * Every Motilal call is a POST that carries `clientcode` in the body, and order
 * quantities go on the wire in LOTS — so placeOrder and modifyOrder resolve the
 * instrument first to get its lot size (see mappers.toQuantityInLot).
 */
const BrokerAdapter = require('../base/BrokerAdapter');
const MotilalHttpClient = require('./MotilalHttpClient');
const config = require('./config');
const mappers = require('./mappers');
const resolver = require('./SymbolResolver');
const normalize = require('../base/normalize');
const { indianMarketStatus } = require('../base/indianMarketStatus');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const { CAPABILITY, ORDER_STATUS } = require('../constants');

const BROKER = 'MOTILAL_OSWAL';

class MotilalAdapter extends BrokerAdapter {
  constructor(ctx = {}) {
    super({ ...ctx, broker: BROKER });
    this.http = new MotilalHttpClient({
      credentials: this.credentials,
      userId: this.userId,
      requestId: ctx.requestId,
      logger: this.logger,
    });
  }

  get clientCode() { return this.credentials.brokerClientId; }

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
    const { symbolToken, lotSize } = await resolver.resolve({ symbol: req.symbol, exchange: req.exchange });
    const body = mappers.toPlaceOrderBody(req, { clientCode: this.clientCode, symbolToken, lotSize });
    const data = await this.http.request(config.ENDPOINTS.PLACE_ORDER, {
      body, category: 'order', operation: 'placeOrder', clientOrderId: req.clientOrderId,
    });
    const orderId = data && (data.uniqueorderid || data.orderid);
    if (!orderId) {
      throw new BrokerError(ERROR_CODE.BROKER_REJECTED, 'Motilal Oswal did not return an order id.', { broker: BROKER });
    }
    return normalize.orderAck({
      success: true, broker: BROKER, orderId, clientOrderId: req.clientOrderId,
      status: ORDER_STATUS.BROKER_ACCEPTED, message: 'Order submitted to Motilal Oswal', raw: data,
    });
  }

  async modifyOrder(req) {
    if (!req.orderId) throw BrokerError.validation('orderId is required.', null, BROKER);
    // A quantity change needs the lot size, which needs the instrument — so the
    // symbol is recovered from the order book when the caller did not send it.
    let lotSize = null;
    let symbol = req.symbol;
    if (req.qty != null) {
      if (!symbol) {
        const existing = (await this.orders({ orderId: req.orderId }))[0];
        if (!existing) {
          throw new BrokerError(ERROR_CODE.ORDER_NOT_FOUND, `Order ${req.orderId} was not found in the Motilal Oswal order book.`, { broker: BROKER });
        }
        symbol = existing.symbol;
        req = { ...req, exchange: req.exchange || existing.exchange };
      }
      ({ lotSize } = await resolver.resolve({ symbol, exchange: req.exchange }));
    }
    const body = mappers.toModifyOrderBody(req, { lotSize, symbol });
    const data = await this.http.request(config.ENDPOINTS.MODIFY_ORDER, {
      body, category: 'order', operation: 'modifyOrder', clientOrderId: req.clientOrderId,
    });
    return normalize.orderAck({
      success: true, broker: BROKER, orderId: (data && data.uniqueorderid) || req.orderId,
      clientOrderId: req.clientOrderId, status: ORDER_STATUS.EXCHANGE_ACCEPTED,
      message: 'Modification submitted', raw: data,
    });
  }

  async cancelOrder(req) {
    if (!req.orderId) throw BrokerError.validation('orderId is required.', null, BROKER);
    const data = await this.http.request(config.ENDPOINTS.CANCEL_ORDER, {
      body: { uniqueorderid: String(req.orderId), clientcode: this.clientCode },
      category: 'order', operation: 'cancelOrder', clientOrderId: req.clientOrderId,
    });
    return normalize.orderAck({
      success: true, broker: BROKER, orderId: (data && data.uniqueorderid) || req.orderId,
      clientOrderId: req.clientOrderId, status: ORDER_STATUS.CANCELLED,
      message: 'Cancellation submitted', raw: data,
    });
  }

  // ─── Queries ───────────────────────────────────────────────────────
  async _list(endpoint, operation) {
    const res = await this.http.request(endpoint, {
      body: { clientcode: this.clientCode }, category: 'nonTrading', operation,
    });
    return (res && res.data) || [];
  }

  async orders(filter = {}) {
    const rows = await this._list(config.ENDPOINTS.ORDER_BOOK, 'orders');
    let list = rows.map(mappers.toOrder).filter(Boolean);
    if (filter.orderId) list = list.filter((o) => String(o.orderId) === String(filter.orderId));
    if (filter.clientOrderId) list = list.filter((o) => o.clientOrderId === filter.clientOrderId);
    return list;
  }

  async positions() {
    const rows = await this._list(config.ENDPOINTS.POSITIONS, 'positions');
    return rows.map(mappers.toPosition).filter(Boolean).filter((p) => p.qty !== 0);
  }

  async holdings() {
    const rows = await this._list(config.ENDPOINTS.HOLDINGS, 'holdings');
    return rows.map(mappers.toHolding).filter(Boolean).filter((h) => h.quantity > 0);
  }

  async funds() {
    const res = await this.http.request(config.ENDPOINTS.FUNDS, {
      body: { clientcode: this.clientCode }, category: 'nonTrading', operation: 'funds',
    });
    return mappers.toFunds(res);
  }

  async history() {
    const rows = await this._list(config.ENDPOINTS.TRADE_BOOK, 'trades');
    return rows.map(mappers.toTrade).filter(Boolean);
  }

  /** Motilal quotes one instrument per call. */
  async quotes(instruments = []) {
    if (!Array.isArray(instruments) || !instruments.length) return [];
    const out = [];
    for (const inst of instruments) {
      try {
        const { symbolToken, exchange } = await resolver.resolve(inst);
        const res = await this.http.request(config.ENDPOINTS.QUOTE, {
          body: { clientcode: this.clientCode, exchange: mappers.toExchange(exchange), scripcode: Number(symbolToken) },
          category: 'data', operation: 'quotes',
        });
        const row = (res && res.data) || res;
        out.push(mappers.toQuote(Array.isArray(row) ? row[0] : row));
      } catch (err) {
        this.logger.warn('Motilal Oswal quote failed', { broker: BROKER, symbol: inst && inst.symbol, err });
      }
    }
    return out.filter(Boolean);
  }

  async marketStatus(exchange) { return indianMarketStatus(exchange); }
}

module.exports = MotilalAdapter;
