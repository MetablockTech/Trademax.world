/**
 * ZerodhaAdapter — implements BrokerAdapter for Zerodha Kite Connect.
 * Live order updates use Kite's websocket (postbacks); until wired,
 * `orderStream` is false and polling reconciliation keeps the unified Order
 * in sync.
 */
const BrokerAdapter = require('../base/BrokerAdapter');
const KiteHttpClient = require('./KiteHttpClient');
const config = require('./config');
const mappers = require('./mappers');
const resolver = require('./SymbolResolver');
const normalize = require('../base/normalize');
const marketHours = require('../../services/marketHours');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const { CAPABILITY, EXCHANGE, EXCHANGE_SESSION_KEY, ORDER_STATUS } = require('../constants');

const BROKER = 'ZERODHA';

class ZerodhaAdapter extends BrokerAdapter {
  constructor(ctx = {}) {
    super({ ...ctx, broker: BROKER });
    this.http = new KiteHttpClient({ credentials: this.credentials, userId: this.userId, requestId: ctx.requestId, logger: this.logger });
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

  _variety(req) {
    if (req.productType === 'CO') return config.VARIETY.CO;
    if (req.amo) return config.VARIETY.AMO;
    return config.VARIETY.REGULAR;
  }

  async placeOrder(req) {
    const form = mappers.toPlaceOrderParams(req);
    const variety = this._variety(req);
    const data = await this.http.request(config.ENDPOINTS.PLACE_ORDER, { params: { variety }, form, category: 'order', operation: 'placeOrder', clientOrderId: req.clientOrderId });
    const orderId = data && data.order_id;
    if (!orderId) throw new BrokerError(ERROR_CODE.BROKER_REJECTED, 'Zerodha did not return an order id.', { broker: BROKER });
    return normalize.orderAck({ success: true, broker: BROKER, orderId, clientOrderId: req.clientOrderId, status: ORDER_STATUS.BROKER_ACCEPTED, message: 'Order submitted to Zerodha', raw: data });
  }

  async modifyOrder(req) {
    if (!req.orderId) throw BrokerError.validation('orderId is required.', null, BROKER);
    const form = mappers.toModifyOrderParams(req);
    const data = await this.http.request(config.ENDPOINTS.MODIFY_ORDER, { params: { variety: config.VARIETY.REGULAR, orderId: req.orderId }, form, category: 'order', operation: 'modifyOrder', clientOrderId: req.clientOrderId });
    return normalize.orderAck({ success: true, broker: BROKER, orderId: (data && data.order_id) || req.orderId, clientOrderId: req.clientOrderId, status: ORDER_STATUS.EXCHANGE_ACCEPTED, message: 'Modification submitted', raw: data });
  }

  async cancelOrder(req) {
    if (!req.orderId) throw BrokerError.validation('orderId is required.', null, BROKER);
    const data = await this.http.request(config.ENDPOINTS.CANCEL_ORDER, { params: { variety: config.VARIETY.REGULAR, orderId: req.orderId }, category: 'order', operation: 'cancelOrder', clientOrderId: req.clientOrderId });
    return normalize.orderAck({ success: true, broker: BROKER, orderId: (data && data.order_id) || req.orderId, clientOrderId: req.clientOrderId, status: ORDER_STATUS.CANCELLED, message: 'Cancellation submitted', raw: data });
  }

  async orders(filter = {}) {
    const rows = await this.http.request(config.ENDPOINTS.ORDERS, { category: 'nonTrading', operation: 'orders' });
    let list = (Array.isArray(rows) ? rows : []).map(mappers.toOrder).filter(Boolean);
    if (filter.orderId) list = list.filter((o) => String(o.orderId) === String(filter.orderId));
    if (filter.clientOrderId) list = list.filter((o) => o.clientOrderId === filter.clientOrderId);
    return list;
  }

  async positions() {
    const data = await this.http.request(config.ENDPOINTS.POSITIONS, { category: 'nonTrading', operation: 'positions' });
    // { net: [...], day: [...] } — net is the authoritative view.
    const rows = (data && data.net) || (Array.isArray(data) ? data : []);
    return rows.map(mappers.toPosition).filter(Boolean).filter((p) => p.qty !== 0);
  }

  async holdings() {
    const rows = await this.http.request(config.ENDPOINTS.HOLDINGS, { category: 'nonTrading', operation: 'holdings' });
    return (Array.isArray(rows) ? rows : []).map(mappers.toHolding).filter(Boolean).filter((h) => h.quantity > 0);
  }

  async funds() {
    const margins = await this.http.request(config.ENDPOINTS.MARGINS, { category: 'nonTrading', operation: 'funds' });
    return mappers.toFunds(margins);
  }

  async history() {
    const rows = await this.http.request(config.ENDPOINTS.TRADES, { category: 'nonTrading', operation: 'trades' });
    return (Array.isArray(rows) ? rows : []).map(mappers.toTrade).filter(Boolean);
  }

  async quotes(instruments = []) {
    if (!Array.isArray(instruments) || !instruments.length) return [];
    // Kite LTP takes i=EXCHANGE:SYMBOL (repeatable).
    const keys = instruments.map((x) => `${String(x.exchange || 'NSE').toUpperCase()}:${String(x.symbol).toUpperCase()}`);
    const data = await this.http.request(config.ENDPOINTS.LTP, { category: 'data', operation: 'ltp', query: { i: keys } });
    const out = [];
    for (const [key, q] of Object.entries(data || {})) {
      const [exchange, symbol] = key.split(':');
      out.push(normalize.quote({ symbol, exchange, lastPrice: normalize.coerce.num(q && q.last_price), securityId: normalize.coerce.str(q && q.instrument_token), raw: q }));
    }
    return out;
  }

  async marketStatus(exchange) {
    const list = exchange ? [String(exchange).toUpperCase()] : [EXCHANGE.NSE, EXCHANGE.BSE, EXCHANGE.NFO, EXCHANGE.MCX];
    return list.map((ex) => {
      const session = marketHours.getSession(EXCHANGE_SESSION_KEY[ex] || ex);
      return normalize.marketStatus({ exchange: ex, state: session.state, isOpen: session.isOpen, opensAt: session.opensAt, closesAt: session.closesAt, reason: session.reason, timezone: 'Asia/Kolkata' });
    });
  }
}

module.exports = ZerodhaAdapter;
