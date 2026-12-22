/**
 * FyersAdapter — implements BrokerAdapter for FYERS API v3.
 *
 * Two FYERS shapes drive the code below: the order write endpoints are all the
 * same path (`/orders/sync`) distinguished only by HTTP verb, and the read
 * endpoints return their payload inline under a named key (orderBook,
 * netPositions, holdings, tradeBook) rather than a plain array.
 */
const BrokerAdapter = require('../base/BrokerAdapter');
const FyersHttpClient = require('./FyersHttpClient');
const config = require('./config');
const mappers = require('./mappers');
const normalize = require('../base/normalize');
const { indianMarketStatus } = require('../base/indianMarketStatus');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const { CAPABILITY, ORDER_STATUS } = require('../constants');

const BROKER = 'FYERS';

class FyersAdapter extends BrokerAdapter {
  constructor(ctx = {}) {
    super({ ...ctx, broker: BROKER });
    this.http = new FyersHttpClient({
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
    const body = mappers.toPlaceOrderBody(req);
    const data = await this.http.request(config.ENDPOINTS.PLACE_ORDER, {
      body, category: 'order', operation: 'placeOrder', clientOrderId: req.clientOrderId,
    });
    const orderId = data && data.id;
    if (!orderId) throw new BrokerError(ERROR_CODE.BROKER_REJECTED, 'FYERS did not return an order id.', { broker: BROKER });
    return normalize.orderAck({
      success: true, broker: BROKER, orderId, clientOrderId: req.clientOrderId,
      status: ORDER_STATUS.BROKER_ACCEPTED, message: 'Order submitted to FYERS', raw: data,
    });
  }

  async modifyOrder(req) {
    if (!req.orderId) throw BrokerError.validation('orderId is required.', null, BROKER);
    const data = await this.http.request(config.ENDPOINTS.MODIFY_ORDER, {
      body: mappers.toModifyOrderBody(req), category: 'order', operation: 'modifyOrder', clientOrderId: req.clientOrderId,
    });
    return normalize.orderAck({
      success: true, broker: BROKER, orderId: (data && data.id) || req.orderId,
      clientOrderId: req.clientOrderId, status: ORDER_STATUS.EXCHANGE_ACCEPTED,
      message: 'Modification submitted', raw: data,
    });
  }

  async cancelOrder(req) {
    if (!req.orderId) throw BrokerError.validation('orderId is required.', null, BROKER);
    // FYERS cancels with a DELETE that carries the id in a JSON body.
    const data = await this.http.request(config.ENDPOINTS.CANCEL_ORDER, {
      body: { id: String(req.orderId) }, category: 'order', operation: 'cancelOrder', clientOrderId: req.clientOrderId,
    });
    return normalize.orderAck({
      success: true, broker: BROKER, orderId: (data && data.id) || req.orderId,
      clientOrderId: req.clientOrderId, status: ORDER_STATUS.CANCELLED,
      message: 'Cancellation submitted', raw: data,
    });
  }

  // ─── Queries ───────────────────────────────────────────────────────
  async orders(filter = {}) {
    const res = await this.http.request(config.ENDPOINTS.ORDER_BOOK, { category: 'nonTrading', operation: 'orders' });
    const rows = (res && res.orderBook) || [];
    let list = rows.map(mappers.toOrder).filter(Boolean);
    if (filter.orderId) list = list.filter((o) => String(o.orderId) === String(filter.orderId));
    if (filter.clientOrderId) list = list.filter((o) => o.clientOrderId === filter.clientOrderId);
    return list;
  }

  async positions() {
    const res = await this.http.request(config.ENDPOINTS.POSITIONS, { category: 'nonTrading', operation: 'positions' });
    const rows = (res && res.netPositions) || [];
    return rows.map(mappers.toPosition).filter(Boolean).filter((p) => p.qty !== 0);
  }

  async holdings() {
    const res = await this.http.request(config.ENDPOINTS.HOLDINGS, { category: 'nonTrading', operation: 'holdings' });
    const rows = (res && res.holdings) || [];
    return rows.map(mappers.toHolding).filter(Boolean).filter((h) => h.quantity > 0);
  }

  async funds() {
    const res = await this.http.request(config.ENDPOINTS.FUNDS, { category: 'nonTrading', operation: 'funds' });
    return mappers.toFunds(res);
  }

  async history() {
    const res = await this.http.request(config.ENDPOINTS.TRADE_BOOK, { category: 'nonTrading', operation: 'trades' });
    const rows = (res && res.tradeBook) || [];
    return rows.map(mappers.toTrade).filter(Boolean);
  }

  /** FYERS batches quotes: `?symbols=NSE:SBIN-EQ,NSE:TCS-EQ` returns `{ d: [...] }`. */
  async quotes(instruments = []) {
    if (!Array.isArray(instruments) || !instruments.length) return [];
    const symbols = instruments
      .map((i) => {
        // One unmappable symbol must not fail the whole batch.
        try { return mappers.toFyersSymbol(i.symbol, i.exchange); } catch (_) { return null; }
      })
      .filter(Boolean);
    if (!symbols.length) return [];
    const res = await this.http.request(config.ENDPOINTS.QUOTES, {
      query: { symbols: symbols.join(',') }, category: 'data', operation: 'quotes',
    });
    return ((res && res.d) || []).map(mappers.toQuote).filter(Boolean);
  }

  async marketStatus(exchange) { return indianMarketStatus(exchange); }
}

module.exports = FyersAdapter;
