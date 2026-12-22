/**
 * BinanceAdapter — BrokerAdapter for Binance Spot (crypto, A-book). Orders route
 * to the user's own Binance account via signed REST. Spot has no positions, so
 * `positions()` is empty and coin balances surface as `holdings()`; `funds()`
 * reports the quote-asset (USDT) cash + total portfolio value. Live streaming is
 * deferred → polling reconciliation keeps the unified Order in sync.
 */
const BrokerAdapter = require('../base/BrokerAdapter');
const BinanceHttpClient = require('./BinanceHttpClient');
const config = require('./config');
const mappers = require('./mappers');
const normalize = require('../base/normalize');
const marketHours = require('../../services/marketHours');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const { CAPABILITY, ORDER_STATUS } = require('../constants');

const BROKER = 'BINANCE';

class BinanceAdapter extends BrokerAdapter {
  constructor(ctx = {}) {
    super({ ...ctx, broker: BROKER });
    this.http = new BinanceHttpClient({ credentials: this.credentials, userId: this.userId, requestId: ctx.requestId, logger: this.logger });
  }

  capabilities() {
    return {
      [CAPABILITY.PLACE_ORDER]: true, [CAPABILITY.MODIFY_ORDER]: false, [CAPABILITY.CANCEL_ORDER]: true,
      [CAPABILITY.POSITIONS]: false, [CAPABILITY.HOLDINGS]: true, [CAPABILITY.FUNDS]: true,
      [CAPABILITY.ORDERS]: true, [CAPABILITY.HISTORY]: true, [CAPABILITY.QUOTES]: true, [CAPABILITY.MARKET_STATUS]: true,
      [CAPABILITY.ORDER_STREAM]: false, [CAPABILITY.TICK_STREAM]: false, [CAPABILITY.OAUTH]: false,
    };
  }

  async connect() { await this.funds(); this._connected = true; return { connected: true, broker: BROKER }; }
  async disconnect() { this._connected = false; }

  // All spot ticker prices → { SYMBOL: price } for balance valuation.
  async _priceMap() {
    try {
      const rows = await this.http.request(config.ENDPOINTS.TICKER_PRICE, { operation: 'tickerPrice', category: 'data' });
      const map = {};
      for (const r of (Array.isArray(rows) ? rows : [])) map[r.symbol] = Number(r.price);
      return map;
    } catch (_) { return {}; }
  }

  async placeOrder(req) {
    const params = mappers.toNewOrderParams(req);
    const data = await this.http.request(config.ENDPOINTS.NEW_ORDER, { query: params, category: 'order', operation: 'placeOrder', clientOrderId: req.clientOrderId });
    const orderId = data && (data.orderId != null ? String(data.orderId) : null);
    if (!orderId) throw new BrokerError(ERROR_CODE.BROKER_REJECTED, 'Binance did not create an order.', { broker: BROKER });
    const filled = normalize.coerce.num(data.executedQty);
    return normalize.orderAck({
      success: true, broker: BROKER, orderId, clientOrderId: data.clientOrderId || req.clientOrderId,
      status: mappers.fromBinanceStatus(data.status),
      averagePrice: filled ? normalize.coerce.num(data.cummulativeQuoteQty) / filled : undefined,
      message: `Order ${String(data.status || 'accepted').toLowerCase()} by Binance`, raw: data,
    });
  }

  async modifyOrder() {
    // Binance spot has no modify — cancel + replace at the app layer.
    throw BrokerError.unsupported('modifyOrder', BROKER);
  }

  async cancelOrder(req) {
    if (!req.orderId && !req.clientOrderId) throw BrokerError.validation('orderId or clientOrderId is required.', null, BROKER);
    const symbol = req.securityId || mappers.toBinanceSymbol(req.symbol);
    if (!symbol) throw BrokerError.validation('symbol is required to cancel a Binance order.', null, BROKER);
    const query = { symbol };
    if (req.orderId) query.orderId = req.orderId; else query.origClientOrderId = req.clientOrderId;
    const data = await this.http.request(config.ENDPOINTS.CANCEL_ORDER, { query, category: 'order', operation: 'cancelOrder', clientOrderId: req.clientOrderId });
    return normalize.orderAck({ success: true, broker: BROKER, orderId: String((data && data.orderId) || req.orderId || ''), clientOrderId: req.clientOrderId, status: ORDER_STATUS.CANCELLED, message: 'Order cancelled', raw: data });
  }

  async orders(filter = {}) {
    // Binance /openOrders needs a symbol for a single-symbol query; omit → all.
    const query = {};
    if (filter.symbol) query.symbol = mappers.toBinanceSymbol(filter.symbol);
    const rows = await this.http.request(config.ENDPOINTS.OPEN_ORDERS, { query, category: 'nonTrading', operation: 'orders' });
    let list = (Array.isArray(rows) ? rows : []).map(mappers.toOrder).filter(Boolean);
    if (filter.orderId) list = list.filter((o) => String(o.orderId) === String(filter.orderId));
    if (filter.clientOrderId) list = list.filter((o) => o.clientOrderId === filter.clientOrderId);
    return list;
  }

  async positions() { return []; } // spot has no positions — see holdings()

  async holdings() {
    const [account, prices] = await Promise.all([
      this.http.request(config.ENDPOINTS.ACCOUNT, { category: 'nonTrading', operation: 'holdings' }),
      this._priceMap(),
    ]);
    return mappers.toHoldings(account, prices);
  }

  async funds() {
    const [account, prices] = await Promise.all([
      this.http.request(config.ENDPOINTS.ACCOUNT, { category: 'nonTrading', operation: 'funds' }),
      this._priceMap(),
    ]);
    return mappers.toFunds(account, prices);
  }

  async history() {
    // myTrades requires a symbol; without one we can't enumerate every pair
    // cheaply, so return [] (the open-orders + order reconciler carry state).
    return [];
  }

  async quotes(instruments = []) {
    if (!Array.isArray(instruments) || !instruments.length) return [];
    const map = await this._priceMap();
    return instruments.map((x) => {
      const bsym = mappers.toBinanceSymbol(x.symbol);
      const px = map[bsym];
      if (px == null) return null;
      return normalize.quote({ symbol: mappers.fromBinanceSymbol(bsym), exchange: 'CRYPTO', lastPrice: px, close: px });
    }).filter(Boolean);
  }

  async marketStatus() {
    const session = marketHours.getCategorySession('CRYPTO');
    return [normalize.marketStatus({ exchange: 'CRYPTO', state: session.state, isOpen: session.isOpen, opensAt: session.opensAt, closesAt: session.closesAt, reason: session.reason, timezone: 'UTC' })];
  }
}

module.exports = BinanceAdapter;
