/**
 * NorenAdapter — one BrokerAdapter implementation serving EVERY broker that
 * runs on the Noren OMS (Shoonya, Flattrade, Profitmart, Zebu, …).
 *
 * This is the Indian-broker twin of MetaApiAdapter: the broker code arrives via
 * `ctx.broker`, so one class covers them all and adding the next Noren broker
 * is a six-line descriptor with no new logic. Anything genuinely broker-
 * specific (base URL, whether QuickAuth exists) lives in `noren/config.js`.
 *
 * Live order updates run over Noren's websocket, which is a later increment —
 * `orderStream` stays false and polling reconciliation keeps the unified Order
 * in sync, exactly as for Zerodha today.
 */
const BrokerAdapter = require('../base/BrokerAdapter');
const NorenHttpClient = require('./NorenHttpClient');
const config = require('./config');
const mappers = require('./mappers');
const resolver = require('./SymbolResolver');
const normalize = require('../base/normalize');
const { indianMarketStatus } = require('../base/indianMarketStatus');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const { CAPABILITY, ORDER_STATUS } = require('../constants');

class NorenAdapter extends BrokerAdapter {
  constructor(ctx = {}) {
    super(ctx);
    this.http = new NorenHttpClient({
      broker: this.broker,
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
    return { connected: true, broker: this.broker };
  }

  async disconnect() { this._connected = false; }

  // ─── Commands ──────────────────────────────────────────────────────
  async placeOrder(req) {
    const { tsym } = await resolver.resolve({ symbol: req.symbol, exchange: req.exchange }, this.broker);
    const jData = mappers.toPlaceOrderParams(req, {
      uid: this.http.uid,
      actid: this.http.actid,
      tsym,
      exchange: req.exchange,
      broker: this.broker,
    });
    const data = await this.http.request(config.ENDPOINTS.PLACE_ORDER, {
      jData, category: 'order', operation: 'placeOrder', clientOrderId: req.clientOrderId,
    });
    const orderId = data && data.norenordno;
    if (!orderId) {
      throw new BrokerError(ERROR_CODE.BROKER_REJECTED, `${this.broker} did not return an order id.`, { broker: this.broker });
    }
    return normalize.orderAck({
      success: true, broker: this.broker, orderId, clientOrderId: req.clientOrderId,
      status: ORDER_STATUS.BROKER_ACCEPTED, message: `Order submitted to ${this.broker}`, raw: data,
    });
  }

  /**
   * Noren's ModifyOrder needs the contract (`tsym` + `exch`) alongside the
   * order id — unlike Kite/Dhan, the order id alone is not enough. Callers that
   * only have an id (a cancel-and-replace from the order book, a risk-driven
   * amend) would otherwise fail with a confusing validation error, so the
   * contract is recovered from the live order book when it wasn't supplied.
   */
  async _contractFor(req) {
    if (req.symbol && req.exchange) {
      const { tsym } = await resolver.resolve({ symbol: req.symbol, exchange: req.exchange }, this.broker);
      return { tsym, exchange: req.exchange };
    }
    const rows = await this.orders({ orderId: req.orderId });
    const existing = rows[0];
    if (!existing) {
      throw new BrokerError(ERROR_CODE.ORDER_NOT_FOUND, `Order ${req.orderId} was not found in the ${this.broker} order book.`, { broker: this.broker });
    }
    // The order book already reports the broker's own tsym — use it verbatim.
    return { tsym: existing.symbol, exchange: existing.exchange };
  }

  async modifyOrder(req) {
    if (!req.orderId) throw BrokerError.validation('orderId is required.', null, this.broker);
    const { tsym, exchange } = await this._contractFor(req);
    const jData = mappers.toModifyOrderParams(req, { uid: this.http.uid, tsym, exchange, broker: this.broker });
    const data = await this.http.request(config.ENDPOINTS.MODIFY_ORDER, {
      jData, category: 'order', operation: 'modifyOrder', clientOrderId: req.clientOrderId,
    });
    return normalize.orderAck({
      success: true, broker: this.broker, orderId: (data && data.result) || req.orderId,
      clientOrderId: req.clientOrderId, status: ORDER_STATUS.EXCHANGE_ACCEPTED,
      message: 'Modification submitted', raw: data,
    });
  }

  async cancelOrder(req) {
    if (!req.orderId) throw BrokerError.validation('orderId is required.', null, this.broker);
    const data = await this.http.request(config.ENDPOINTS.CANCEL_ORDER, {
      jData: { uid: this.http.uid, norenordno: String(req.orderId) },
      category: 'order', operation: 'cancelOrder', clientOrderId: req.clientOrderId,
    });
    return normalize.orderAck({
      success: true, broker: this.broker, orderId: (data && data.result) || req.orderId,
      clientOrderId: req.clientOrderId, status: ORDER_STATUS.CANCELLED,
      message: 'Cancellation submitted', raw: data,
    });
  }

  // ─── Queries ───────────────────────────────────────────────────────
  async orders(filter = {}) {
    const rows = await this.http.request(config.ENDPOINTS.ORDER_BOOK, {
      jData: { uid: this.http.uid }, category: 'nonTrading', operation: 'orders', allowEmpty: true,
    });
    let list = (Array.isArray(rows) ? rows : []).map(mappers.toOrder).filter(Boolean);
    if (filter.orderId) list = list.filter((o) => String(o.orderId) === String(filter.orderId));
    if (filter.clientOrderId) list = list.filter((o) => o.clientOrderId === filter.clientOrderId);
    return list;
  }

  async positions() {
    const rows = await this.http.request(config.ENDPOINTS.POSITION_BOOK, {
      jData: { uid: this.http.uid, actid: this.http.actid }, category: 'nonTrading', operation: 'positions', allowEmpty: true,
    });
    return (Array.isArray(rows) ? rows : [])
      .map(mappers.toPosition)
      .filter(Boolean)
      // A closed intraday position stays in the book at netqty 0 — the
      // portfolio screen only wants live exposure.
      .filter((p) => p.qty !== 0);
  }

  async holdings() {
    const rows = await this.http.request(config.ENDPOINTS.HOLDINGS, {
      // prd 'C' = the CNC/delivery bucket, which is what "holdings" means.
      jData: { uid: this.http.uid, actid: this.http.actid, prd: config.PRODUCT.CNC },
      category: 'nonTrading', operation: 'holdings', allowEmpty: true,
    });
    return (Array.isArray(rows) ? rows : [])
      .map(mappers.toHolding)
      .filter(Boolean)
      .filter((h) => h.quantity > 0);
  }

  async funds() {
    const data = await this.http.request(config.ENDPOINTS.LIMITS, {
      jData: { uid: this.http.uid, actid: this.http.actid }, category: 'nonTrading', operation: 'funds',
    });
    return mappers.toFunds(data);
  }

  async history() {
    const rows = await this.http.request(config.ENDPOINTS.TRADE_BOOK, {
      jData: { uid: this.http.uid, actid: this.http.actid }, category: 'nonTrading', operation: 'trades', allowEmpty: true,
    });
    return (Array.isArray(rows) ? rows : []).map(mappers.toTrade).filter(Boolean);
  }

  /**
   * Resolve the numeric exchange token Noren needs for a quote. Preferred
   * source is the platform catalogue; SearchScrip is the fallback so a symbol
   * we haven't imported still quotes.
   */
  async _tokenFor({ symbol, exchange }) {
    const resolved = await resolver.resolve({ symbol, exchange }, this.broker);
    if (resolved.securityId) return { token: resolved.securityId, exchange: resolved.exchange };

    const data = await this.http.request(config.ENDPOINTS.SEARCH_SCRIP, {
      jData: { uid: this.http.uid, exch: resolved.exchange, stext: resolved.tsym },
      category: 'data', operation: 'searchScrip',
    });
    const hit = (data && Array.isArray(data.values) ? data.values : [])
      .find((v) => String(v.tsym).toUpperCase() === resolved.tsym);
    if (!hit) {
      throw new BrokerError(ERROR_CODE.SYMBOL_NOT_FOUND, `${this.broker} could not resolve "${symbol}" on ${resolved.exchange}.`, { broker: this.broker });
    }
    return { token: hit.token, exchange: resolved.exchange };
  }

  /**
   * Noren has no batch quote endpoint — one GetQuotes call per instrument. The
   * calls run sequentially on purpose: the rate limiter meters them, and a
   * parallel burst across a large watchlist is exactly what trips a broker's
   * per-second ceiling. One bad symbol never blanks the whole response.
   */
  async quotes(instruments = []) {
    if (!Array.isArray(instruments) || !instruments.length) return [];
    const out = [];
    for (const inst of instruments) {
      try {
        const { token, exchange } = await this._tokenFor(inst);
        const data = await this.http.request(config.ENDPOINTS.GET_QUOTES, {
          jData: { uid: this.http.uid, exch: exchange, token: String(token) },
          category: 'data', operation: 'quotes',
        });
        out.push(mappers.toQuote(data));
      } catch (err) {
        this.logger.warn('Noren quote failed', { broker: this.broker, symbol: inst && inst.symbol, err });
      }
    }
    return out.filter(Boolean);
  }

  async marketStatus(exchange) {
    return indianMarketStatus(exchange);
  }

  async getAccount() {
    return { broker: this.broker, connected: this._connected, clientId: this.http.actid };
  }
}

module.exports = NorenAdapter;
