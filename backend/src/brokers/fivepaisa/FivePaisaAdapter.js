/**
 * FivePaisaAdapter — implements BrokerAdapter for the 5paisa OpenAPI.
 *
 * Every call is a POST carrying `ClientCode`, and the HTTP client adds the
 * `{ head, body }` envelope, so this adapter only ever deals in plain payloads.
 */
const BrokerAdapter = require('../base/BrokerAdapter');
const FivePaisaHttpClient = require('./FivePaisaHttpClient');
const config = require('./config');
const mappers = require('./mappers');
const resolver = require('./SymbolResolver');
const normalize = require('../base/normalize');
const { indianMarketStatus } = require('../base/indianMarketStatus');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const { CAPABILITY, ORDER_STATUS } = require('../constants');

const BROKER = 'FIVEPAISA';

class FivePaisaAdapter extends BrokerAdapter {
  constructor(ctx = {}) {
    super({ ...ctx, broker: BROKER });
    this.http = new FivePaisaHttpClient({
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
    const { scripCode } = await resolver.resolve({ symbol: req.symbol, exchange: req.exchange });
    const body = mappers.toPlaceOrderBody(req, { clientCode: this.clientCode, scripCode });
    const data = await this.http.request(config.ENDPOINTS.PLACE_ORDER, {
      body, category: 'order', operation: 'placeOrder', clientOrderId: req.clientOrderId,
    });
    const orderId = data && (data.ExchOrderID || data.BrokerOrderID);
    if (!orderId || String(orderId) === '0') {
      throw new BrokerError(ERROR_CODE.BROKER_REJECTED, '5paisa did not return an exchange order id.', { broker: BROKER });
    }
    return normalize.orderAck({
      success: true, broker: BROKER, orderId: String(orderId), clientOrderId: req.clientOrderId,
      status: ORDER_STATUS.BROKER_ACCEPTED, message: 'Order submitted to 5paisa', raw: data,
    });
  }

  async modifyOrder(req) {
    if (!req.orderId) throw BrokerError.validation('orderId is required.', null, BROKER);
    const data = await this.http.request(config.ENDPOINTS.MODIFY_ORDER, {
      body: mappers.toModifyOrderBody(req, { clientCode: this.clientCode }),
      category: 'order', operation: 'modifyOrder', clientOrderId: req.clientOrderId,
    });
    return normalize.orderAck({
      success: true, broker: BROKER, orderId: (data && data.ExchOrderID) || req.orderId,
      clientOrderId: req.clientOrderId, status: ORDER_STATUS.EXCHANGE_ACCEPTED,
      message: 'Modification submitted', raw: data,
    });
  }

  async cancelOrder(req) {
    if (!req.orderId) throw BrokerError.validation('orderId is required.', null, BROKER);
    const data = await this.http.request(config.ENDPOINTS.CANCEL_ORDER, {
      body: { ClientCode: this.clientCode, ExchOrderID: String(req.orderId), AppSource: config.APP_SOURCE },
      category: 'order', operation: 'cancelOrder', clientOrderId: req.clientOrderId,
    });
    return normalize.orderAck({
      success: true, broker: BROKER, orderId: (data && data.ExchOrderID) || req.orderId,
      clientOrderId: req.clientOrderId, status: ORDER_STATUS.CANCELLED,
      message: 'Cancellation submitted', raw: data,
    });
  }

  // ─── Queries ───────────────────────────────────────────────────────
  /** 5paisa nests its list payloads under a per-endpoint key. */
  async _list(endpoint, operation, key) {
    const data = await this.http.request(endpoint, {
      body: { ClientCode: this.clientCode }, category: 'nonTrading', operation,
    });
    if (Array.isArray(data)) return data;
    return (data && (data[key] || data.Data)) || [];
  }

  async orders(filter = {}) {
    const rows = await this._list(config.ENDPOINTS.ORDER_BOOK, 'orders', 'OrderBookDetail');
    let list = rows.map(mappers.toOrder).filter(Boolean);
    if (filter.orderId) list = list.filter((o) => String(o.orderId) === String(filter.orderId));
    if (filter.clientOrderId) list = list.filter((o) => o.clientOrderId === filter.clientOrderId);
    return list;
  }

  async positions() {
    const rows = await this._list(config.ENDPOINTS.POSITIONS, 'positions', 'NetPositionDetail');
    return rows.map(mappers.toPosition).filter(Boolean).filter((p) => p.qty !== 0);
  }

  async holdings() {
    const rows = await this._list(config.ENDPOINTS.HOLDINGS, 'holdings', 'Data');
    return rows.map(mappers.toHolding).filter(Boolean).filter((h) => h.quantity > 0);
  }

  async funds() {
    const data = await this.http.request(config.ENDPOINTS.FUNDS, {
      body: { ClientCode: this.clientCode }, category: 'nonTrading', operation: 'funds',
    });
    return mappers.toFunds(data);
  }

  async history() {
    const rows = await this._list(config.ENDPOINTS.TRADE_BOOK, 'trades', 'TradeBookDetail');
    return rows.map(mappers.toTrade).filter(Boolean);
  }

  /**
   * 5paisa batches quotes: MarketFeed takes a list of venue + scrip-code pairs.
   * Symbols that cannot be resolved are dropped rather than failing the batch.
   */
  async quotes(instruments = []) {
    if (!Array.isArray(instruments) || !instruments.length) return [];
    const resolved = await resolver.resolveMany(instruments);
    const ok = resolved.filter((r) => r.ok);
    if (!ok.length) return [];

    const marketFeedData = ok.map((r) => {
      const venue = mappers.toVenue(r.exchange);
      return { Exch: venue.exchange, ExchType: venue.exchangeType, ScripCode: Number(r.scripCode) };
    });
    const data = await this.http.request(config.ENDPOINTS.MARKET_FEED, {
      body: { ClientCode: this.clientCode, MarketFeedData: marketFeedData },
      category: 'data', operation: 'quotes',
    });
    const rows = (data && data.Data) || [];
    return rows.map((row) => normalize.quote({
      symbol: row.Token ? (ok.find((r) => String(r.scripCode) === String(row.Token)) || {}).symbol : row.Symbol,
      exchange: mappers.fromVenue(row.Exch, row.ExchType),
      lastPrice: Number(row.LastRate) || 0,
      open: Number(row.OpenRate) || 0,
      high: Number(row.High) || 0,
      low: Number(row.Low) || 0,
      close: Number(row.PClose) || 0,
      volume: Number(row.TotalQty) || 0,
      securityId: row.Token != null ? String(row.Token) : null,
      raw: row,
    })).filter(Boolean);
  }

  async marketStatus(exchange) { return indianMarketStatus(exchange); }
}

module.exports = FivePaisaAdapter;
