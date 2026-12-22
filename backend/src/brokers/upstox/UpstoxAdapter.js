/**
 * UpstoxAdapter — implements BrokerAdapter for Upstox API v2.
 *
 * Live order updates run over Upstox's portfolio-feed websocket, which is a
 * later increment: `orderStream` stays false and polling reconciliation keeps
 * the unified Order in sync, as it does for Zerodha today.
 */
const BrokerAdapter = require('../base/BrokerAdapter');
const UpstoxHttpClient = require('./UpstoxHttpClient');
const config = require('./config');
const mappers = require('./mappers');
const resolver = require('./SymbolResolver');
const normalize = require('../base/normalize');
const { indianMarketStatus } = require('../base/indianMarketStatus');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const { CAPABILITY, ORDER_STATUS } = require('../constants');

const BROKER = 'UPSTOX';

class UpstoxAdapter extends BrokerAdapter {
  constructor(ctx = {}) {
    super({ ...ctx, broker: BROKER });
    this.http = new UpstoxHttpClient({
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

  async connect() {
    await this.funds();
    this._connected = true;
    return { connected: true, broker: BROKER };
  }

  async disconnect() { this._connected = false; }

  // ─── Commands ──────────────────────────────────────────────────────
  async placeOrder(req) {
    const { instrumentKey } = await resolver.resolve({ symbol: req.symbol, exchange: req.exchange, instrumentKey: req.instrumentKey });
    const body = mappers.toPlaceOrderBody(req, instrumentKey);
    const data = await this.http.request(config.ENDPOINTS.PLACE_ORDER, {
      body, category: 'order', operation: 'placeOrder', clientOrderId: req.clientOrderId,
    });
    const orderId = data && (data.order_id || (Array.isArray(data.order_ids) && data.order_ids[0]));
    if (!orderId) {
      throw new BrokerError(ERROR_CODE.BROKER_REJECTED, 'Upstox did not return an order id.', { broker: BROKER });
    }
    return normalize.orderAck({
      success: true, broker: BROKER, orderId, clientOrderId: req.clientOrderId,
      status: ORDER_STATUS.BROKER_ACCEPTED, message: 'Order submitted to Upstox', raw: data,
    });
  }

  async modifyOrder(req) {
    if (!req.orderId) throw BrokerError.validation('orderId is required.', null, BROKER);
    const body = mappers.toModifyOrderBody(req);
    const data = await this.http.request(config.ENDPOINTS.MODIFY_ORDER, {
      body, category: 'order', operation: 'modifyOrder', clientOrderId: req.clientOrderId,
    });
    return normalize.orderAck({
      success: true, broker: BROKER, orderId: (data && data.order_id) || req.orderId,
      clientOrderId: req.clientOrderId, status: ORDER_STATUS.EXCHANGE_ACCEPTED,
      message: 'Modification submitted', raw: data,
    });
  }

  async cancelOrder(req) {
    if (!req.orderId) throw BrokerError.validation('orderId is required.', null, BROKER);
    // Upstox cancel is a DELETE with the id in the query string, not the body.
    const data = await this.http.request(config.ENDPOINTS.CANCEL_ORDER, {
      query: { order_id: String(req.orderId) },
      category: 'order', operation: 'cancelOrder', clientOrderId: req.clientOrderId,
    });
    return normalize.orderAck({
      success: true, broker: BROKER, orderId: (data && data.order_id) || req.orderId,
      clientOrderId: req.clientOrderId, status: ORDER_STATUS.CANCELLED,
      message: 'Cancellation submitted', raw: data,
    });
  }

  // ─── Queries ───────────────────────────────────────────────────────
  async orders(filter = {}) {
    const rows = await this.http.request(config.ENDPOINTS.ORDER_BOOK, { category: 'nonTrading', operation: 'orders' });
    let list = (Array.isArray(rows) ? rows : []).map(mappers.toOrder).filter(Boolean);
    if (filter.orderId) list = list.filter((o) => String(o.orderId) === String(filter.orderId));
    if (filter.clientOrderId) list = list.filter((o) => o.clientOrderId === filter.clientOrderId);
    return list;
  }

  async positions() {
    const rows = await this.http.request(config.ENDPOINTS.POSITIONS, { category: 'nonTrading', operation: 'positions' });
    return (Array.isArray(rows) ? rows : [])
      .map(mappers.toPosition)
      .filter(Boolean)
      // A squared-off intraday position stays in the book at quantity 0.
      .filter((p) => p.qty !== 0);
  }

  async holdings() {
    const rows = await this.http.request(config.ENDPOINTS.HOLDINGS, { category: 'nonTrading', operation: 'holdings' });
    return (Array.isArray(rows) ? rows : [])
      .map(mappers.toHolding)
      .filter(Boolean)
      .filter((h) => h.quantity > 0);
  }

  async funds() {
    const data = await this.http.request(config.ENDPOINTS.FUNDS, { category: 'nonTrading', operation: 'funds' });
    return mappers.toFunds(data);
  }

  async history() {
    const rows = await this.http.request(config.ENDPOINTS.TRADES, { category: 'nonTrading', operation: 'trades' });
    return (Array.isArray(rows) ? rows : []).map(mappers.toTrade).filter(Boolean);
  }

  /**
   * Upstox quotes ARE batched — one call takes a comma-separated
   * `instrument_key` list and returns an object keyed by "EXCHANGE:SYMBOL".
   * Symbols we cannot resolve are skipped rather than failing the batch.
   */
  async quotes(instruments = []) {
    if (!Array.isArray(instruments) || !instruments.length) return [];
    const resolved = await resolver.resolveMany(instruments);
    const keys = resolved.filter((r) => r.ok).map((r) => r.instrumentKey);
    if (!keys.length) return [];

    const data = await this.http.request(config.ENDPOINTS.QUOTES, {
      query: { instrument_key: keys.join(',') },
      category: 'data', operation: 'quotes',
    });

    const out = [];
    for (const [key, row] of Object.entries(data || {})) {
      // Key is "NSE_EQ:RELIANCE" — the symbol half is what the platform uses.
      const [, symbol] = key.split(':');
      out.push(mappers.toQuote({ ...row, symbol: row.symbol || symbol }));
    }
    return out.filter(Boolean);
  }

  async marketStatus(exchange) {
    return indianMarketStatus(exchange);
  }
}

module.exports = UpstoxAdapter;
