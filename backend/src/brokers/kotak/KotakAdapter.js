/**
 * KotakAdapter — implements BrokerAdapter for the Kotak Securities Neo API.
 *
 * Neo order writes take a form body carrying `jData=<json>` (the same envelope
 * Noren uses) while its reads are plain GETs, which is why the two halves of
 * this adapter look different from each other.
 */
const BrokerAdapter = require('../base/BrokerAdapter');
const KotakHttpClient = require('./KotakHttpClient');
const config = require('./config');
const mappers = require('./mappers');
const resolver = require('./SymbolResolver');
const normalize = require('../base/normalize');
const { indianMarketStatus } = require('../base/indianMarketStatus');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const { CAPABILITY, ORDER_STATUS } = require('../constants');

const BROKER = 'KOTAK';

class KotakAdapter extends BrokerAdapter {
  constructor(ctx = {}) {
    super({ ...ctx, broker: BROKER });
    this.http = new KotakHttpClient({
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
      [CAPABILITY.ORDERS]: true, [CAPABILITY.HISTORY]: true,
      // Neo serves quotes over its websocket feed, not a REST endpoint.
      [CAPABILITY.QUOTES]: false,
      [CAPABILITY.MARKET_STATUS]: true,
      [CAPABILITY.ORDER_STREAM]: false, [CAPABILITY.TICK_STREAM]: false, [CAPABILITY.OAUTH]: false,
    };
  }

  async connect() { await this.funds(); this._connected = true; return { connected: true, broker: BROKER }; }
  async disconnect() { this._connected = false; }

  // ─── Commands ──────────────────────────────────────────────────────
  async placeOrder(req) {
    const { tradingSymbol } = await resolver.resolve({ symbol: req.symbol, exchange: req.exchange });
    const jData = mappers.toPlaceOrderJData(req, { tradingSymbol });
    const data = await this.http.request(config.ENDPOINTS.PLACE_ORDER, {
      form: { jData: JSON.stringify(jData) },
      category: 'order', operation: 'placeOrder', clientOrderId: req.clientOrderId,
    });
    const orderId = data && (data.nOrdNo || data.orderId);
    if (!orderId) {
      throw new BrokerError(ERROR_CODE.BROKER_REJECTED, 'Kotak Neo did not return an order id.', { broker: BROKER });
    }
    return normalize.orderAck({
      success: true, broker: BROKER, orderId, clientOrderId: req.clientOrderId,
      status: ORDER_STATUS.BROKER_ACCEPTED, message: 'Order submitted to Kotak Neo', raw: data,
    });
  }

  /**
   * Neo replaces the order outright on a modify, so the full target state must
   * be sent. Anything the caller omitted is taken from the live order book —
   * otherwise a price-only amend would reset the quantity and product.
   */
  async modifyOrder(req) {
    if (!req.orderId) throw BrokerError.validation('orderId is required.', null, BROKER);
    const existing = (await this.orders({ orderId: req.orderId }))[0];
    if (!existing) {
      throw new BrokerError(ERROR_CODE.ORDER_NOT_FOUND, `Order ${req.orderId} was not found in the Kotak Neo order book.`, { broker: BROKER });
    }
    const exchange = req.exchange || existing.exchange;
    const { tradingSymbol } = await resolver.resolve({
      symbol: String(req.symbol || existing.symbol).replace(/-EQ$/i, ''),
      exchange,
    });
    const merged = {
      orderId: req.orderId,
      securityId: existing.securityId,
      qty: req.qty != null ? req.qty : existing.qty,
      price: req.price != null ? req.price : existing.price,
      triggerPrice: req.triggerPrice != null ? req.triggerPrice : existing.triggerPrice,
      orderType: req.orderType || existing.orderType,
      validity: req.validity || existing.validity,
      disclosedQty: req.disclosedQty != null ? req.disclosedQty : 0,
    };
    const jData = mappers.toModifyOrderJData(merged, {
      tradingSymbol, exchange, productType: existing.productType,
    });
    const data = await this.http.request(config.ENDPOINTS.MODIFY_ORDER, {
      form: { jData: JSON.stringify(jData) },
      category: 'order', operation: 'modifyOrder', clientOrderId: req.clientOrderId,
    });
    return normalize.orderAck({
      success: true, broker: BROKER, orderId: (data && data.nOrdNo) || req.orderId,
      clientOrderId: req.clientOrderId, status: ORDER_STATUS.EXCHANGE_ACCEPTED,
      message: 'Modification submitted', raw: data,
    });
  }

  async cancelOrder(req) {
    if (!req.orderId) throw BrokerError.validation('orderId is required.', null, BROKER);
    const data = await this.http.request(config.ENDPOINTS.CANCEL_ORDER, {
      form: { jData: JSON.stringify({ on: String(req.orderId), am: 'NO' }) },
      category: 'order', operation: 'cancelOrder', clientOrderId: req.clientOrderId,
    });
    return normalize.orderAck({
      success: true, broker: BROKER, orderId: (data && (data.nOrdNo || data.result)) || req.orderId,
      clientOrderId: req.clientOrderId, status: ORDER_STATUS.CANCELLED,
      message: 'Cancellation submitted', raw: data,
    });
  }

  // ─── Queries ───────────────────────────────────────────────────────
  async orders(filter = {}) {
    const res = await this.http.request(config.ENDPOINTS.ORDER_BOOK, { category: 'nonTrading', operation: 'orders' });
    const rows = (res && res.data) || [];
    let list = rows.map(mappers.toOrder).filter(Boolean);
    if (filter.orderId) list = list.filter((o) => String(o.orderId) === String(filter.orderId));
    if (filter.clientOrderId) list = list.filter((o) => o.clientOrderId === filter.clientOrderId);
    return list;
  }

  async positions() {
    const res = await this.http.request(config.ENDPOINTS.POSITIONS, { category: 'nonTrading', operation: 'positions' });
    const rows = (res && res.data) || [];
    return rows.map(mappers.toPosition).filter(Boolean).filter((p) => p.qty !== 0);
  }

  async holdings() {
    const res = await this.http.request(config.ENDPOINTS.HOLDINGS, { category: 'nonTrading', operation: 'holdings' });
    const rows = (res && res.data) || [];
    return rows.map(mappers.toHolding).filter(Boolean).filter((h) => h.quantity > 0);
  }

  async funds() {
    const res = await this.http.request(config.ENDPOINTS.FUNDS, { category: 'nonTrading', operation: 'funds' });
    return mappers.toFunds(res);
  }

  async history() {
    const res = await this.http.request(config.ENDPOINTS.TRADE_BOOK, { category: 'nonTrading', operation: 'trades' });
    const rows = (res && res.data) || [];
    return rows.map(mappers.toTrade).filter(Boolean);
  }

  async marketStatus(exchange) { return indianMarketStatus(exchange); }
}

module.exports = KotakAdapter;
