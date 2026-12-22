/**
 * GrowwAdapter — implements BrokerAdapter for the Groww trading API.
 *
 * Groww requires a `segment` alongside the order id on modify and cancel, so
 * those paths recover it from the live order book when the caller supplies only
 * an id — the same recovery the Noren and Alice Blue adapters perform.
 */
const BrokerAdapter = require('../base/BrokerAdapter');
const GrowwHttpClient = require('./GrowwHttpClient');
const config = require('./config');
const mappers = require('./mappers');
const normalize = require('../base/normalize');
const { indianMarketStatus } = require('../base/indianMarketStatus');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const { CAPABILITY, ORDER_STATUS } = require('../constants');

const BROKER = 'GROWW';

class GrowwAdapter extends BrokerAdapter {
  constructor(ctx = {}) {
    super({ ...ctx, broker: BROKER });
    this.http = new GrowwHttpClient({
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
      [CAPABILITY.ORDERS]: true, [CAPABILITY.HISTORY]: false, [CAPABILITY.QUOTES]: true, [CAPABILITY.MARKET_STATUS]: true,
      [CAPABILITY.ORDER_STREAM]: false, [CAPABILITY.TICK_STREAM]: false, [CAPABILITY.OAUTH]: false,
    };
  }

  async connect() { await this.funds(); this._connected = true; return { connected: true, broker: BROKER }; }
  async disconnect() { this._connected = false; }

  /** Recover the Groww segment for an order id that arrived bare. */
  async _segmentFor(req) {
    if (req.exchange) return mappers.toVenue(req.exchange).segment;
    const existing = (await this.orders({ orderId: req.orderId }))[0];
    if (!existing) {
      throw new BrokerError(ERROR_CODE.ORDER_NOT_FOUND, `Order ${req.orderId} was not found in the Groww order book.`, { broker: BROKER });
    }
    return mappers.toVenue(existing.exchange).segment;
  }

  // ─── Commands ──────────────────────────────────────────────────────
  async placeOrder(req) {
    const body = mappers.toPlaceOrderBody(req);
    const data = await this.http.request(config.ENDPOINTS.PLACE_ORDER, {
      body, category: 'order', operation: 'placeOrder', clientOrderId: req.clientOrderId,
    });
    const orderId = data && (data.groww_order_id || data.order_id);
    if (!orderId) throw new BrokerError(ERROR_CODE.BROKER_REJECTED, 'Groww did not return an order id.', { broker: BROKER });
    return normalize.orderAck({
      success: true, broker: BROKER, orderId, clientOrderId: req.clientOrderId,
      status: mappers.fromOrderStatus(data.order_status) || ORDER_STATUS.BROKER_ACCEPTED,
      message: 'Order submitted to Groww', raw: data,
    });
  }

  async modifyOrder(req) {
    if (!req.orderId) throw BrokerError.validation('orderId is required.', null, BROKER);
    const segment = await this._segmentFor(req);
    const data = await this.http.request(config.ENDPOINTS.MODIFY_ORDER, {
      body: mappers.toModifyOrderBody({ ...req, segment }),
      category: 'order', operation: 'modifyOrder', clientOrderId: req.clientOrderId,
    });
    return normalize.orderAck({
      success: true, broker: BROKER, orderId: (data && data.groww_order_id) || req.orderId,
      clientOrderId: req.clientOrderId, status: ORDER_STATUS.EXCHANGE_ACCEPTED,
      message: 'Modification submitted', raw: data,
    });
  }

  async cancelOrder(req) {
    if (!req.orderId) throw BrokerError.validation('orderId is required.', null, BROKER);
    const segment = await this._segmentFor(req);
    const data = await this.http.request(config.ENDPOINTS.CANCEL_ORDER, {
      body: { groww_order_id: String(req.orderId), segment },
      category: 'order', operation: 'cancelOrder', clientOrderId: req.clientOrderId,
    });
    return normalize.orderAck({
      success: true, broker: BROKER, orderId: (data && data.groww_order_id) || req.orderId,
      clientOrderId: req.clientOrderId, status: ORDER_STATUS.CANCELLED,
      message: 'Cancellation submitted', raw: data,
    });
  }

  // ─── Queries ───────────────────────────────────────────────────────
  async orders(filter = {}) {
    const data = await this.http.request(config.ENDPOINTS.ORDER_BOOK, {
      query: { page: 0, page_size: 100 }, category: 'nonTrading', operation: 'orders',
    });
    const rows = Array.isArray(data) ? data : (data && data.order_list) || [];
    let list = rows.map(mappers.toOrder).filter(Boolean);
    if (filter.orderId) list = list.filter((o) => String(o.orderId) === String(filter.orderId));
    if (filter.clientOrderId) list = list.filter((o) => o.clientOrderId === filter.clientOrderId);
    return list;
  }

  async positions() {
    const data = await this.http.request(config.ENDPOINTS.POSITIONS, { category: 'nonTrading', operation: 'positions' });
    const rows = Array.isArray(data) ? data : (data && data.positions) || [];
    return rows.map(mappers.toPosition).filter(Boolean).filter((p) => p.qty !== 0);
  }

  async holdings() {
    const data = await this.http.request(config.ENDPOINTS.HOLDINGS, { category: 'nonTrading', operation: 'holdings' });
    const rows = Array.isArray(data) ? data : (data && data.holdings) || [];
    return rows.map(mappers.toHolding).filter(Boolean).filter((h) => h.quantity > 0);
  }

  async funds() {
    const data = await this.http.request(config.ENDPOINTS.FUNDS, { category: 'nonTrading', operation: 'funds' });
    return mappers.toFunds(data);
  }

  /**
   * Groww exposes trades per ORDER rather than a day trade book, so there is no
   * account-wide history call to make. Declared unsupported rather than
   * returning an empty array, which a reports screen would render as "no trades
   * today" — a wrong answer dressed as a real one.
   */
  async history() {
    throw BrokerError.unsupported('history', BROKER);
  }

  /** Groww quotes one instrument per call, metered by the rate limiter. */
  async quotes(instruments = []) {
    if (!Array.isArray(instruments) || !instruments.length) return [];
    const out = [];
    for (const inst of instruments) {
      try {
        const { exchange, segment } = mappers.toVenue(inst.exchange);
        const row = await this.http.request(config.ENDPOINTS.QUOTE, {
          query: { exchange, segment, trading_symbol: String(inst.symbol).toUpperCase() },
          category: 'data', operation: 'quotes',
        });
        out.push(mappers.toQuote({ ...row, exchange, segment, trading_symbol: inst.symbol }));
      } catch (err) {
        this.logger.warn('Groww quote failed', { broker: BROKER, symbol: inst && inst.symbol, err });
      }
    }
    return out.filter(Boolean);
  }

  async marketStatus(exchange) { return indianMarketStatus(exchange); }
}

module.exports = GrowwAdapter;
