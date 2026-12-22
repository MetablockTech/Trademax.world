/**
 * BreezeAdapter — implements BrokerAdapter for the ICICI Direct Breeze API.
 *
 * Breeze sends a JSON body on GET requests too, so the read methods below pass
 * `body` rather than `query`. Order writes reuse one `/order` path across four
 * HTTP verbs.
 */
const BrokerAdapter = require('../base/BrokerAdapter');
const BreezeHttpClient = require('./BreezeHttpClient');
const config = require('./config');
const mappers = require('./mappers');
const resolver = require('./SymbolResolver');
const normalize = require('../base/normalize');
const { indianMarketStatus } = require('../base/indianMarketStatus');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const { CAPABILITY, ORDER_STATUS } = require('../constants');

const BROKER = 'ICICI_DIRECT';

/** Breeze date filters use ISO instants. */
const isoDay = (d) => `${d.toISOString().split('T')[0]}T00:00:00.000Z`;

class BreezeAdapter extends BrokerAdapter {
  constructor(ctx = {}) {
    super({ ...ctx, broker: BROKER });
    this.http = new BreezeHttpClient({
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
    const inst = await resolver.resolve({ symbol: req.symbol, exchange: req.exchange });
    const body = mappers.toPlaceOrderBody({ ...req, symbol: inst.stockCode }, inst);
    const data = await this.http.request(config.ENDPOINTS.PLACE_ORDER, {
      body, category: 'order', operation: 'placeOrder', clientOrderId: req.clientOrderId,
    });
    const orderId = data && data.order_id;
    if (!orderId) {
      throw new BrokerError(ERROR_CODE.BROKER_REJECTED, 'ICICI Direct did not return an order id.', { broker: BROKER });
    }
    return normalize.orderAck({
      success: true, broker: BROKER, orderId: String(orderId), clientOrderId: req.clientOrderId,
      status: ORDER_STATUS.BROKER_ACCEPTED, message: 'Order submitted to ICICI Direct', raw: data,
    });
  }

  /** Breeze needs the exchange on modify and cancel, so recover it if absent. */
  async _exchangeFor(req) {
    if (req.exchange) return req.exchange;
    const existing = (await this.orders({ orderId: req.orderId }))[0];
    if (!existing) {
      throw new BrokerError(ERROR_CODE.ORDER_NOT_FOUND, `Order ${req.orderId} was not found in the ICICI Direct order book.`, { broker: BROKER });
    }
    return existing.exchange;
  }

  async modifyOrder(req) {
    if (!req.orderId) throw BrokerError.validation('orderId is required.', null, BROKER);
    const exchange = await this._exchangeFor(req);
    const data = await this.http.request(config.ENDPOINTS.MODIFY_ORDER, {
      body: mappers.toModifyOrderBody({ ...req, exchange }),
      category: 'order', operation: 'modifyOrder', clientOrderId: req.clientOrderId,
    });
    return normalize.orderAck({
      success: true, broker: BROKER, orderId: (data && data.order_id) || req.orderId,
      clientOrderId: req.clientOrderId, status: ORDER_STATUS.EXCHANGE_ACCEPTED,
      message: 'Modification submitted', raw: data,
    });
  }

  async cancelOrder(req) {
    if (!req.orderId) throw BrokerError.validation('orderId is required.', null, BROKER);
    const exchange = await this._exchangeFor(req);
    const data = await this.http.request(config.ENDPOINTS.CANCEL_ORDER, {
      body: { order_id: String(req.orderId), exchange_code: mappers.toExchange(exchange) },
      category: 'order', operation: 'cancelOrder', clientOrderId: req.clientOrderId,
    });
    return normalize.orderAck({
      success: true, broker: BROKER, orderId: (data && data.order_id) || req.orderId,
      clientOrderId: req.clientOrderId, status: ORDER_STATUS.CANCELLED,
      message: 'Cancellation submitted', raw: data,
    });
  }

  // ─── Queries ───────────────────────────────────────────────────────
  /**
   * The Breeze order book is date-filtered and returns ONE exchange per call,
   * so the segments are queried together and merged — otherwise an F&O order
   * would be invisible on an equity-only fetch.
   */
  async orders(filter = {}) {
    const to = new Date();
    const from = new Date(to.getTime() - 7 * 24 * 60 * 60 * 1000);
    const segments = filter.exchange ? [filter.exchange] : ['NSE', 'NFO'];

    const batches = await Promise.all(segments.map(async (ex) => {
      try {
        const data = await this.http.request(config.ENDPOINTS.ORDER_BOOK, {
          body: { exchange_code: mappers.toExchange(ex), from_date: isoDay(from), to_date: isoDay(to) },
          category: 'nonTrading', operation: 'orders',
        });
        return Array.isArray(data) ? data : [];
      } catch (err) {
        // A segment the account is not enabled for must not blank the rest.
        this.logger.warn('Breeze order book segment failed', { broker: BROKER, exchange: ex, err });
        return [];
      }
    }));

    let list = batches.flat().map(mappers.toOrder).filter(Boolean);
    if (filter.orderId) list = list.filter((o) => String(o.orderId) === String(filter.orderId));
    if (filter.clientOrderId) list = list.filter((o) => o.clientOrderId === filter.clientOrderId);
    return list;
  }

  async positions() {
    const data = await this.http.request(config.ENDPOINTS.POSITIONS, {
      body: {}, category: 'nonTrading', operation: 'positions',
    });
    const rows = Array.isArray(data) ? data : [];
    return rows.map(mappers.toPosition).filter(Boolean).filter((p) => p.qty !== 0);
  }

  async holdings() {
    const data = await this.http.request(config.ENDPOINTS.HOLDINGS, {
      body: { exchange_code: 'NSE' }, category: 'nonTrading', operation: 'holdings',
    });
    const rows = Array.isArray(data) ? data : [];
    return rows.map(mappers.toHolding).filter(Boolean).filter((h) => h.quantity > 0);
  }

  async funds() {
    const data = await this.http.request(config.ENDPOINTS.FUNDS, {
      body: {}, category: 'nonTrading', operation: 'funds',
    });
    return mappers.toFunds(data);
  }

  async history() {
    const to = new Date();
    const from = new Date(to.getTime() - 7 * 24 * 60 * 60 * 1000);
    const data = await this.http.request(config.ENDPOINTS.TRADE_BOOK, {
      body: { exchange_code: 'NSE', from_date: isoDay(from), to_date: isoDay(to) },
      category: 'nonTrading', operation: 'trades',
    });
    const rows = Array.isArray(data) ? data : [];
    return rows.map(mappers.toTrade).filter(Boolean);
  }

  /** Breeze quotes one instrument per call. */
  async quotes(instruments = []) {
    if (!Array.isArray(instruments) || !instruments.length) return [];
    const out = [];
    for (const inst of instruments) {
      try {
        const r = await resolver.resolve(inst);
        const data = await this.http.request(config.ENDPOINTS.QUOTES, {
          body: {
            stock_code: r.stockCode,
            exchange_code: mappers.toExchange(r.exchange),
            expiry_date: r.expiryDate || '',
            product_type: r.isDerivative ? (r.optionType ? 'options' : 'futures') : 'cash',
            right: r.optionType ? mappers.toRight(r.optionType) : '',
            strike_price: r.strike != null ? String(r.strike) : '',
          },
          category: 'data', operation: 'quotes',
        });
        const row = Array.isArray(data) ? data[0] : data;
        out.push(mappers.toQuote(row));
      } catch (err) {
        this.logger.warn('ICICI Direct quote failed', { broker: BROKER, symbol: inst && inst.symbol, err });
      }
    }
    return out.filter(Boolean);
  }

  async marketStatus(exchange) { return indianMarketStatus(exchange); }
}

module.exports = BreezeAdapter;
