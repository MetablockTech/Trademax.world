/**
 * AngelAdapter — implements BrokerAdapter for Angel One SmartAPI.
 *
 * Compact composition root: an HTTP client + mappers + resolver. Live order
 * updates use Angel's binary websocket (a separate integration); until then
 * `orderStream` is false and the platform's polling reconciliation keeps the
 * unified Order in sync — the same "websocket where available, else poll"
 * contract every broker follows.
 */
const BrokerAdapter = require('../base/BrokerAdapter');
const AngelHttpClient = require('./AngelHttpClient');
const config = require('./config');
const mappers = require('./mappers');
const resolver = require('./SymbolResolver');
const normalize = require('../base/normalize');
const marketHours = require('../../services/marketHours');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const { CAPABILITY, EXCHANGE, EXCHANGE_SESSION_KEY, ORDER_STATUS } = require('../constants');

const BROKER = 'ANGEL_ONE';

class AngelAdapter extends BrokerAdapter {
  constructor(ctx = {}) {
    super({ ...ctx, broker: BROKER });
    this.http = new AngelHttpClient({ credentials: this.credentials, userId: this.userId, requestId: ctx.requestId, logger: this.logger });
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

  async placeOrder(req) {
    const r = await resolver.resolve({ symbol: req.symbol, exchange: req.exchange, securityId: req.securityId });
    const body = mappers.toPlaceOrderBody({ ...req, securityId: r.securityId });
    const data = await this.http.request(config.ENDPOINTS.PLACE_ORDER, { body, category: 'order', operation: 'placeOrder', clientOrderId: req.clientOrderId });
    const orderId = data && (data.orderid || data.orderId);
    if (!orderId) throw new BrokerError(ERROR_CODE.BROKER_REJECTED, 'Angel One did not return an order id.', { broker: BROKER });
    return normalize.orderAck({ success: true, broker: BROKER, orderId, clientOrderId: req.clientOrderId, status: ORDER_STATUS.BROKER_ACCEPTED, message: 'Order submitted to Angel One', raw: data });
  }

  async modifyOrder(req) {
    if (!req.orderId) throw BrokerError.validation('orderId is required.', null, BROKER);
    const body = mappers.toModifyOrderBody(req);
    const data = await this.http.request(config.ENDPOINTS.MODIFY_ORDER, { body, category: 'order', operation: 'modifyOrder', clientOrderId: req.clientOrderId });
    return normalize.orderAck({ success: true, broker: BROKER, orderId: (data && data.orderid) || req.orderId, clientOrderId: req.clientOrderId, status: ORDER_STATUS.EXCHANGE_ACCEPTED, message: 'Modification submitted', raw: data });
  }

  async cancelOrder(req) {
    if (!req.orderId) throw BrokerError.validation('orderId is required.', null, BROKER);
    const data = await this.http.request(config.ENDPOINTS.CANCEL_ORDER, { body: { variety: config.VARIETY.NORMAL, orderid: String(req.orderId) }, category: 'order', operation: 'cancelOrder', clientOrderId: req.clientOrderId });
    return normalize.orderAck({ success: true, broker: BROKER, orderId: (data && data.orderid) || req.orderId, clientOrderId: req.clientOrderId, status: ORDER_STATUS.CANCELLED, message: 'Cancellation submitted', raw: data });
  }

  async orders(filter = {}) {
    const rows = await this.http.request(config.ENDPOINTS.ORDER_BOOK, { category: 'nonTrading', operation: 'orderBook' });
    let list = (Array.isArray(rows) ? rows : []).map(mappers.toOrder).filter(Boolean);
    if (filter.orderId) list = list.filter((o) => String(o.orderId) === String(filter.orderId));
    if (filter.clientOrderId) list = list.filter((o) => o.clientOrderId === filter.clientOrderId);
    return list;
  }

  async positions() {
    const rows = await this.http.request(config.ENDPOINTS.POSITIONS, { category: 'nonTrading', operation: 'positions' });
    return (Array.isArray(rows) ? rows : []).map(mappers.toPosition).filter(Boolean).filter((p) => p.qty !== 0);
  }

  async holdings() {
    const data = await this.http.request(config.ENDPOINTS.HOLDINGS, { category: 'nonTrading', operation: 'holdings' });
    // getAllHolding returns { holdings: [...], totalholding: {...} } or an array.
    const rows = Array.isArray(data) ? data : (data && data.holdings) || [];
    return rows.map(mappers.toHolding).filter(Boolean).filter((h) => h.quantity > 0);
  }

  async funds() {
    const data = await this.http.request(config.ENDPOINTS.RMS, { category: 'nonTrading', operation: 'funds' });
    return mappers.toFunds(Array.isArray(data) ? data[0] : data);
  }

  async history(range = {}) {
    const rows = await this.http.request(config.ENDPOINTS.TRADE_BOOK, { category: 'nonTrading', operation: 'tradeBook' });
    return (Array.isArray(rows) ? rows : []).map(mappers.toTrade).filter(Boolean);
  }

  async quotes(instruments = []) {
    if (!Array.isArray(instruments) || !instruments.length) return [];
    const resolved = await resolver.resolveMany(instruments);
    const out = [];
    for (const r of resolved) {
      if (!r.ok) continue;
      try {
        const data = await this.http.request(config.ENDPOINTS.LTP, {
          category: 'data', operation: 'ltp',
          body: { exchange: mappers.toExchange(r.exchange), tradingsymbol: mappers.angelTradingSymbol(r.symbol, r.exchange), symboltoken: String(r.securityId) },
        });
        out.push(normalize.quote({ symbol: r.symbol, exchange: r.exchange, securityId: r.securityId, lastPrice: normalize.coerce.num(data && data.ltp), open: normalize.coerce.num(data && data.open), high: normalize.coerce.num(data && data.high), low: normalize.coerce.num(data && data.low), close: normalize.coerce.num(data && data.close), raw: data }));
      } catch (_) { /* skip a failed symbol */ }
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

module.exports = AngelAdapter;
