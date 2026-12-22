/**
 * OandaAdapter — implements BrokerAdapter for OANDA v20 (forex/CFD, A-book).
 * Market orders execute instantly; "modify" replaces a pending order, "close"
 * of a market position squares off. Streaming (OANDA has a pricing/transaction
 * stream) is deferred → polling reconciliation keeps the unified Order in sync.
 */
const BrokerAdapter = require('../base/BrokerAdapter');
const OandaHttpClient = require('./OandaHttpClient');
const config = require('./config');
const mappers = require('./mappers');
const normalize = require('../base/normalize');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const { CAPABILITY, ORDER_STATUS } = require('../constants');

const BROKER = 'OANDA';

class OandaAdapter extends BrokerAdapter {
  constructor(ctx = {}) {
    super({ ...ctx, broker: BROKER });
    this.http = new OandaHttpClient({ credentials: this.credentials, userId: this.userId, requestId: ctx.requestId, logger: this.logger });
  }

  capabilities() {
    return {
      [CAPABILITY.PLACE_ORDER]: true, [CAPABILITY.MODIFY_ORDER]: true, [CAPABILITY.CANCEL_ORDER]: true,
      [CAPABILITY.POSITIONS]: true, [CAPABILITY.HOLDINGS]: false, [CAPABILITY.FUNDS]: true,
      [CAPABILITY.ORDERS]: true, [CAPABILITY.HISTORY]: true, [CAPABILITY.QUOTES]: true, [CAPABILITY.MARKET_STATUS]: true,
      [CAPABILITY.ORDER_STREAM]: false, [CAPABILITY.TICK_STREAM]: false, [CAPABILITY.OAUTH]: false,
    };
  }

  async connect() { await this.funds(); this._connected = true; return { connected: true, broker: BROKER }; }
  async disconnect() { this._connected = false; }

  async placeOrder(req) {
    const body = mappers.toPlaceOrderBody(req);
    const data = await this.http.request(config.ENDPOINTS.PLACE_ORDER, { body, category: 'order', operation: 'placeOrder', clientOrderId: req.clientOrderId });
    const create = data.orderCreateTransaction || {};
    const fill = data.orderFillTransaction;
    const orderId = (fill && fill.orderID) || create.id;
    if (!orderId) throw new BrokerError(ERROR_CODE.BROKER_REJECTED, 'OANDA did not create an order.', { broker: BROKER });
    return normalize.orderAck({
      success: true, broker: BROKER, orderId, clientOrderId: req.clientOrderId,
      status: fill ? ORDER_STATUS.FILLED : ORDER_STATUS.EXCHANGE_ACCEPTED,
      averagePrice: fill ? normalize.coerce.num(fill.price) : undefined,
      message: fill ? 'Filled by OANDA' : 'Order accepted by OANDA', raw: data,
    });
  }

  async modifyOrder(req) {
    if (!req.orderId) throw BrokerError.validation('orderId is required.', null, BROKER);
    // OANDA replaces a pending order with a new one carrying the changes.
    const body = mappers.toPlaceOrderBody(req);
    const data = await this.http.request(config.ENDPOINTS.REPLACE_ORDER, { params: { orderId: req.orderId }, body, category: 'order', operation: 'modifyOrder', clientOrderId: req.clientOrderId });
    const create = data.orderCreateTransaction || {};
    return normalize.orderAck({ success: true, broker: BROKER, orderId: create.id || req.orderId, clientOrderId: req.clientOrderId, status: ORDER_STATUS.EXCHANGE_ACCEPTED, message: 'Order replaced', raw: data });
  }

  async cancelOrder(req) {
    if (!req.orderId) throw BrokerError.validation('orderId is required.', null, BROKER);
    const data = await this.http.request(config.ENDPOINTS.CANCEL_ORDER, { params: { orderId: req.orderId }, category: 'order', operation: 'cancelOrder', clientOrderId: req.clientOrderId });
    return normalize.orderAck({ success: true, broker: BROKER, orderId: req.orderId, clientOrderId: req.clientOrderId, status: ORDER_STATUS.CANCELLED, message: 'Order cancelled', raw: data });
  }

  async orders(filter = {}) {
    const data = await this.http.request(config.ENDPOINTS.ORDERS, { category: 'nonTrading', operation: 'orders', query: { count: 200 } });
    let list = ((data && data.orders) || []).map(mappers.toOrder).filter(Boolean);
    if (filter.orderId) list = list.filter((o) => String(o.orderId) === String(filter.orderId));
    if (filter.clientOrderId) list = list.filter((o) => o.clientOrderId === filter.clientOrderId);
    return list;
  }

  async positions() {
    const data = await this.http.request(config.ENDPOINTS.OPEN_POSITIONS, { category: 'nonTrading', operation: 'positions' });
    return ((data && data.positions) || []).flatMap(mappers.toPositions);
  }

  async holdings() { return []; } // forex has no demat holdings

  async funds() {
    const data = await this.http.request(config.ENDPOINTS.SUMMARY, { category: 'nonTrading', operation: 'funds' });
    return mappers.toFunds(data);
  }

  async history() {
    const data = await this.http.request(config.ENDPOINTS.TRADES, { category: 'nonTrading', operation: 'trades', query: { count: 200, state: 'ALL' } });
    return ((data && data.trades) || []).map(mappers.toTrade).filter(Boolean);
  }

  async quotes(instruments = []) {
    if (!Array.isArray(instruments) || !instruments.length) return [];
    const insts = instruments.map((x) => mappers.toOandaInstrument(x.symbol)).join(',');
    const data = await this.http.request(config.ENDPOINTS.PRICING, { category: 'data', operation: 'pricing', query: { instruments: insts } });
    return ((data && data.prices) || []).map(mappers.toQuote).filter(Boolean);
  }

  async marketStatus() {
    // Forex trades 24×5 (Sun 22:00 → Fri 22:00 UTC). Reuse the platform calendar.
    const marketHours = require('../../services/marketHours');
    const session = marketHours.getCategorySession('FOREX');
    return [normalize.marketStatus({ exchange: 'FOREX', state: session.state, isOpen: session.isOpen, opensAt: session.opensAt, closesAt: session.closesAt, reason: session.reason, timezone: 'UTC' })];
  }
}

module.exports = OandaAdapter;
