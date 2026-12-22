/**
 * CryptoAdapter — one BrokerAdapter serving every spec-driven spot exchange
 * (Bybit, KuCoin, Bitget, Kraken, Gate.io, Crypto.com, MEXC, CoinDCX).
 *
 * Shaped like BinanceAdapter on purpose, because spot is spot everywhere:
 * there are no positions, coin balances surface as holdings, `funds()` reports
 * quote-asset cash plus the marked value of the rest, and there is no modify —
 * spot exchanges cancel and replace. Live streaming is deferred, so the polling
 * reconciler keeps the unified Order in sync.
 *
 * Binance and Coinbase keep their own hand-written adapters: they were here
 * first, they work, and folding them in would be churn for no behaviour change.
 */
const BrokerAdapter = require('../base/BrokerAdapter');
const CryptoHttpClient = require('./CryptoHttpClient');
const mappers = require('./mappers');
const normalize = require('../base/normalize');
const marketHours = require('../../services/marketHours');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const { CAPABILITY, ORDER_STATUS } = require('../constants');

class CryptoAdapter extends BrokerAdapter {
  constructor(ctx = {}) {
    const spec = ctx.spec;
    super({ ...ctx, broker: spec.code });
    this.spec = spec;
    this.http = new CryptoHttpClient({
      spec, credentials: this.credentials, userId: this.userId,
      requestId: ctx.requestId, logger: this.logger,
    });
  }

  capabilities() {
    return {
      [CAPABILITY.PLACE_ORDER]: true, [CAPABILITY.MODIFY_ORDER]: false, [CAPABILITY.CANCEL_ORDER]: true,
      [CAPABILITY.POSITIONS]: false, [CAPABILITY.HOLDINGS]: true, [CAPABILITY.FUNDS]: true,
      [CAPABILITY.ORDERS]: true, [CAPABILITY.HISTORY]: false, [CAPABILITY.QUOTES]: true, [CAPABILITY.MARKET_STATUS]: true,
      [CAPABILITY.ORDER_STREAM]: false, [CAPABILITY.TICK_STREAM]: false, [CAPABILITY.OAUTH]: false,
    };
  }

  async connect() { await this.funds(); this._connected = true; return { connected: true, broker: this.spec.code }; }
  async disconnect() { this._connected = false; }

  /** All spot prices keyed by the EXCHANGE's own symbol, for valuing balances. */
  async _priceMap() {
    try {
      // Some venues serve spot/futures/options from one ticker path and refuse
      // a call that doesn't say which — hence the optional builder.
      const { query, body: reqBody } = (this.spec.build.tickers ? this.spec.build.tickers() : {});
      const body = await this.http.request(this.spec.endpoints.TICKERS, { query, body: reqBody, operation: 'tickers', category: 'data' });
      const map = {};
      for (const t of this.spec.parse.tickers(body)) if (t.symbol) map[t.symbol] = t.price;
      return map;
    } catch (_) {
      // Valuation is a nice-to-have; funds/holdings must still return.
      return {};
    }
  }

  async _balances() {
    const { query, body } = this.spec.build.balances();
    const raw = await this.http.request(this.spec.endpoints.BALANCES, {
      query, body, category: 'nonTrading', operation: 'balances',
    });
    return this.spec.parse.balances(raw) || [];
  }

  async placeOrder(req) {
    const intent = mappers.toOrderIntent(this.spec, req);
    if (!intent.symbol) throw BrokerError.validation('symbol is required.', null, this.spec.code);
    if (!(intent.qty > 0)) throw BrokerError.validation('qty must be greater than zero.', null, this.spec.code);
    if (intent.type !== 'MARKET' && !(intent.price > 0) && !(intent.trigger > 0)) {
      throw BrokerError.validation('price is required for a limit order.', null, this.spec.code);
    }

    const { query, body } = this.spec.build.newOrder(intent);
    const data = await this.http.request(this.spec.endpoints.NEW_ORDER, {
      query, body, category: 'order', operation: 'placeOrder', clientOrderId: req.clientOrderId,
    });

    const ack = this.spec.parse.ack(data) || {};
    if (!ack.orderId) {
      throw new BrokerError(ERROR_CODE.BROKER_REJECTED, `${this.spec.name} did not create an order.`, { broker: this.spec.code });
    }
    return normalize.orderAck({
      success: true, broker: this.spec.code, orderId: String(ack.orderId),
      clientOrderId: ack.clientOrderId || req.clientOrderId,
      status: ack.status ? mappers.toStatus(ack.status) : ORDER_STATUS.EXCHANGE_ACCEPTED,
      message: `Order accepted by ${this.spec.name}`, raw: data,
    });
  }

  async modifyOrder() {
    // No spot exchange here supports amend — cancel + replace at the app layer.
    throw BrokerError.unsupported('modifyOrder', this.spec.code);
  }

  async cancelOrder(req) {
    if (!req.orderId && !req.clientOrderId) {
      throw BrokerError.validation('orderId or clientOrderId is required.', null, this.spec.code);
    }
    const symbol = req.securityId || mappers.toExchangeSymbol(this.spec, req.symbol);
    const ctx = { orderId: req.orderId, clientOrderId: req.clientOrderId, symbol };
    const { query, body } = this.spec.build.cancelOrder(ctx);
    const data = await this.http.request(this.spec.endpoints.CANCEL_ORDER, {
      query, body, ctx, category: 'order', operation: 'cancelOrder', clientOrderId: req.clientOrderId,
    });
    return normalize.orderAck({
      success: true, broker: this.spec.code,
      orderId: String(req.orderId || (this.spec.parse.ack(data) || {}).orderId || ''),
      clientOrderId: req.clientOrderId, status: ORDER_STATUS.CANCELLED,
      message: 'Order cancelled', raw: data,
    });
  }

  async orders(filter = {}) {
    const symbol = filter.symbol ? mappers.toExchangeSymbol(this.spec, filter.symbol) : null;
    const { query, body } = this.spec.build.openOrders({ symbol });
    const raw = await this.http.request(this.spec.endpoints.OPEN_ORDERS, {
      query, body, category: 'nonTrading', operation: 'orders',
    });
    let list = (this.spec.parse.orders(raw) || []).map((r) => mappers.toOrder(this.spec, r)).filter(Boolean);
    if (filter.orderId) list = list.filter((o) => String(o.orderId) === String(filter.orderId));
    if (filter.clientOrderId) list = list.filter((o) => o.clientOrderId === filter.clientOrderId);
    return list;
  }

  async positions() { return []; } // spot has no positions — see holdings()

  async holdings() {
    const [balances, prices] = await Promise.all([this._balances(), this._priceMap()]);
    return mappers.toHoldings(this.spec, balances, prices);
  }

  async funds() {
    const [balances, prices] = await Promise.all([this._balances(), this._priceMap()]);
    return mappers.toFunds(this.spec, balances, prices);
  }

  async history() {
    // Trade history needs a per-symbol query on every one of these APIs, so
    // enumerating it is unbounded. Open orders + the reconciler carry state.
    return [];
  }

  async quotes(instruments = []) {
    if (!Array.isArray(instruments) || !instruments.length) return [];
    const map = await this._priceMap();
    return instruments.map((x) => {
      const exSym = mappers.toExchangeSymbol(this.spec, x.symbol);
      const px = map[exSym];
      if (px == null) return null;
      return normalize.quote({
        symbol: mappers.fromExchangeSymbol(this.spec, exSym),
        exchange: 'CRYPTO', lastPrice: px, close: px,
      });
    }).filter(Boolean);
  }

  async marketStatus() {
    const session = marketHours.getCategorySession('CRYPTO');
    return [normalize.marketStatus({
      exchange: 'CRYPTO', state: session.state, isOpen: session.isOpen,
      opensAt: session.opensAt, closesAt: session.closesAt,
      reason: session.reason, timezone: 'UTC',
    })];
  }
}

module.exports = CryptoAdapter;
