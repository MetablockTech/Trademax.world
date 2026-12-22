/**
 * CoinbaseAdapter — BrokerAdapter for Coinbase (crypto, A-book). Two auth modes:
 *
 *  • HMAC key  → Coinbase ADVANCED TRADE v3 (limit + market orders, best pricing).
 *  • OAuth token ("Login with Coinbase") → the retail v2 API (Bearer). v2 gives
 *    balances + basic MARKET buy/sell, so an OAuth-logged-in user can view their
 *    portfolio and place simple orders WITHOUT pasting API keys. Limit orders /
 *    advanced features still need HMAC keys.
 *
 * Mode is inferred from the stored credentials: an API key present ⇒ HMAC/v3;
 * only a bearer accessToken ⇒ OAuth/v2. Spot has no positions, so positions()
 * is empty and balances surface as holdings(); funds() reports quote cash + total.
 */
const BrokerAdapter = require('../base/BrokerAdapter');
const CoinbaseHttpClient = require('./CoinbaseHttpClient');
const config = require('./config');
const mappers = require('./mappers');
const normalize = require('../base/normalize');
const marketHours = require('../../services/marketHours');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const { CAPABILITY, ORDER_STATUS, ORDER_SIDE, ORDER_TYPE } = require('../constants');

const BROKER = 'COINBASE';
const n = normalize.coerce.num;
const V2_BASE = () => process.env.COINBASE_V2_BASE || 'https://api.coinbase.com';

class CoinbaseAdapter extends BrokerAdapter {
  constructor(ctx = {}) {
    super({ ...ctx, broker: BROKER });
    // OAuth (Bearer) connections carry only an accessToken; HMAC carries an apiKey too.
    this._oauth = !this.credentials.apiKey && !!this.credentials.accessToken;
    if (!this._oauth) {
      this.http = new CoinbaseHttpClient({ credentials: this.credentials, userId: this.userId, requestId: ctx.requestId, logger: this.logger });
    }
  }

  capabilities() {
    return {
      [CAPABILITY.PLACE_ORDER]: true, [CAPABILITY.MODIFY_ORDER]: false, [CAPABILITY.CANCEL_ORDER]: !this._oauth,
      [CAPABILITY.POSITIONS]: false, [CAPABILITY.HOLDINGS]: true, [CAPABILITY.FUNDS]: true,
      [CAPABILITY.ORDERS]: !this._oauth, [CAPABILITY.HISTORY]: !this._oauth, [CAPABILITY.QUOTES]: true, [CAPABILITY.MARKET_STATUS]: true,
      [CAPABILITY.ORDER_STREAM]: false, [CAPABILITY.TICK_STREAM]: false, [CAPABILITY.OAUTH]: true,
    };
  }

  async connect() { this._oauth ? await this._v2Accounts() : await this._accounts(); this._connected = true; return { connected: true, broker: BROKER }; }
  async disconnect() { this._connected = false; }

  // ── OAuth v2 (Bearer) helpers ───────────────────────────────────────
  async _v2(path, { method = 'GET', body } = {}) {
    const res = await fetch(`${V2_BASE()}${path}`, {
      method,
      headers: { Authorization: `Bearer ${this.credentials.accessToken}`, 'Content-Type': 'application/json', 'CB-VERSION': process.env.COINBASE_V2_VERSION || '2024-06-01', Accept: 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(config.TIMEOUTS.default),
    });
    const text = await res.text();
    let json = null; if (text) { try { json = JSON.parse(text); } catch (_) { json = { raw: text.slice(0, 300) }; } }
    if (!res.ok) {
      const msg = (json && json.errors && json.errors[0] && json.errors[0].message) || (json && json.message) || `Coinbase v2 ${res.status}`;
      throw new BrokerError(res.status === 401 ? ERROR_CODE.INVALID_TOKEN : ERROR_CODE.BROKER_REJECTED, `Coinbase: ${msg}`, { broker: BROKER });
    }
    return json || {};
  }
  async _v2Accounts() {
    const out = []; let url = '/v2/accounts?limit=100';
    for (let i = 0; i < 5 && url; i++) {
      const d = await this._v2(url);
      out.push(...((d && d.data) || []));
      url = d && d.pagination && d.pagination.next_uri ? d.pagination.next_uri.replace(/^https?:\/\/[^/]+/, '') : null;
    }
    return out;
  }
  async _v2Spot(product) {
    try { const d = await this._v2(`/v2/prices/${product}/spot`); return Number(d && d.data && d.data.amount) || 0; }
    catch (_) { return 0; }
  }
  _v2Cur = (a) => (a && a.currency && (a.currency.code || a.currency)) || null;
  _v2Amt = (a) => n(a && a.balance && a.balance.amount);

  // ── HMAC v3 helpers (existing) ──────────────────────────────────────
  async _accounts() {
    const data = await this.http.request(config.ENDPOINTS.ACCOUNTS, { category: 'nonTrading', operation: 'accounts', query: { limit: 250 } });
    return (data && data.accounts) || [];
  }
  async _priceOf(productId) {
    try { const p = await this.http.request(config.ENDPOINTS.PRODUCT, { params: { productId }, category: 'data', operation: 'product' }); return Number(p && p.price) || 0; }
    catch (_) { return 0; }
  }
  async _priceMap(accounts) {
    const quote = config.QUOTE_ASSET;
    const held = (accounts || []).filter((a) => a.currency !== quote && (Number(a.available_balance?.value) + Number(a.hold?.value)) > 0).map((a) => `${a.currency}-${quote}`);
    const map = {};
    await Promise.all(held.map(async (pid) => { map[pid] = await this._priceOf(pid); }));
    return map;
  }

  // ── Orders ──────────────────────────────────────────────────────────
  async placeOrder(req) {
    if (this._oauth) return this._placeOrderV2(req);
    const body = mappers.toPlaceOrderBody(req);
    const data = await this.http.request(config.ENDPOINTS.PLACE_ORDER, { body, category: 'order', operation: 'placeOrder', clientOrderId: req.clientOrderId });
    if (data && data.success === false) {
      const er = data.error_response || {};
      throw new BrokerError(ERROR_CODE.BROKER_REJECTED, er.message || er.error || 'Coinbase rejected the order.', { broker: BROKER, details: er });
    }
    const sr = (data && data.success_response) || {};
    const orderId = sr.order_id || (data && data.order_id);
    if (!orderId) throw new BrokerError(ERROR_CODE.BROKER_REJECTED, 'Coinbase did not create an order.', { broker: BROKER });
    return normalize.orderAck({ success: true, broker: BROKER, orderId, clientOrderId: sr.client_order_id || req.clientOrderId, status: ORDER_STATUS.EXCHANGE_ACCEPTED, message: 'Order accepted by Coinbase', raw: data });
  }

  // OAuth/v2 order: MARKET buy/sell of `qty` base units on the base-currency
  // wallet, committed immediately. (v2 has no limit orders — those need keys.)
  async _placeOrderV2(req) {
    if (req.orderType === ORDER_TYPE.LIMIT) {
      throw new BrokerError(ERROR_CODE.UNSUPPORTED_OPERATION, 'Limit orders on a Coinbase login need API keys — add them, or place a market order.', { broker: BROKER });
    }
    const base = mappers.toProduct(req.symbol).split('-')[0];
    const accounts = await this._v2Accounts();
    const acct = accounts.find((a) => this._v2Cur(a) === base);
    if (!acct) throw new BrokerError(ERROR_CODE.SYMBOL_NOT_FOUND, `No Coinbase ${base} wallet found.`, { broker: BROKER });
    const kind = req.side === ORDER_SIDE.SELL ? 'sells' : 'buys';
    const data = await this._v2(`/v2/accounts/${acct.id}/${kind}`, { method: 'POST', body: { amount: String(Math.abs(n(req.qty))), currency: base, commit: true } });
    const tx = (data && data.data) || {};
    if (!tx.id) throw new BrokerError(ERROR_CODE.BROKER_REJECTED, 'Coinbase did not create the order.', { broker: BROKER });
    const st = String(tx.status || '').toLowerCase();
    return normalize.orderAck({
      success: true, broker: BROKER, orderId: tx.id, clientOrderId: req.clientOrderId,
      status: st === 'completed' ? ORDER_STATUS.FILLED : ORDER_STATUS.EXCHANGE_ACCEPTED,
      averagePrice: tx.subtotal && tx.amount ? n(tx.subtotal.amount) / n(tx.amount.amount) : undefined,
      message: `Coinbase ${kind.slice(0, -1)} ${st || 'accepted'}`, raw: data,
    });
  }

  async modifyOrder() { throw BrokerError.unsupported('modifyOrder', BROKER); }

  async cancelOrder(req) {
    if (this._oauth) throw new BrokerError(ERROR_CODE.UNSUPPORTED_OPERATION, 'A Coinbase login places instant market orders — nothing to cancel. Use API keys for cancellable limit orders.', { broker: BROKER });
    if (!req.orderId) throw BrokerError.validation('orderId is required.', null, BROKER);
    const data = await this.http.request(config.ENDPOINTS.CANCEL_ORDERS, { body: { order_ids: [String(req.orderId)] }, category: 'order', operation: 'cancelOrder', clientOrderId: req.clientOrderId });
    const result = (data && data.results && data.results[0]) || {};
    if (result.success === false) throw new BrokerError(ERROR_CODE.BROKER_REJECTED, `Coinbase could not cancel the order (${result.failure_reason || 'unknown'}).`, { broker: BROKER, details: result });
    return normalize.orderAck({ success: true, broker: BROKER, orderId: req.orderId, clientOrderId: req.clientOrderId, status: ORDER_STATUS.CANCELLED, message: 'Order cancelled', raw: data });
  }

  async orders(filter = {}) {
    if (this._oauth) return []; // v2 orders are instant — no open-order book
    const query = { order_status: 'OPEN', limit: 200 };
    if (filter.symbol) query.product_id = mappers.toProduct(filter.symbol);
    const data = await this.http.request(config.ENDPOINTS.LIST_ORDERS, { query, category: 'nonTrading', operation: 'orders' });
    let list = ((data && data.orders) || []).map(mappers.toOrder).filter(Boolean);
    if (filter.orderId) list = list.filter((o) => String(o.orderId) === String(filter.orderId));
    if (filter.clientOrderId) list = list.filter((o) => o.clientOrderId === filter.clientOrderId);
    return list;
  }

  async positions() { return []; } // spot — see holdings()

  // ── Portfolio ───────────────────────────────────────────────────────
  async holdings() {
    if (this._oauth) {
      const accounts = await this._v2Accounts();
      const quote = config.QUOTE_ASSET;
      const nonZero = accounts.filter((a) => this._v2Amt(a) > 0 && this._v2Cur(a) !== quote);
      return Promise.all(nonZero.map(async (a) => {
        const cur = this._v2Cur(a); const amt = this._v2Amt(a);
        const px = await this._v2Spot(`${cur}-${quote}`);
        return normalize.holding({ symbol: `${cur}${quote}`, exchange: 'CRYPTO', quantity: amt, averagePrice: 0, currentPrice: px, currentValue: +(amt * px).toFixed(2), raw: a });
      }));
    }
    const accounts = await this._accounts();
    return mappers.toHoldings(accounts, await this._priceMap(accounts));
  }

  async funds() {
    if (this._oauth) {
      const accounts = await this._v2Accounts();
      const quote = config.QUOTE_ASSET;
      let cash = 0; let total = 0;
      const others = [];
      for (const a of accounts) {
        const cur = this._v2Cur(a); const amt = this._v2Amt(a);
        if (cur === quote) { cash += amt; total += amt; } else if (amt > 0) others.push({ cur, amt });
      }
      for (const o of others) { const px = await this._v2Spot(`${o.cur}-${quote}`); total += o.amt * px; }
      return normalize.funds({ availableCash: +cash.toFixed(2), utilizedMargin: 0, totalBalance: +total.toFixed(2), withdrawableBalance: +cash.toFixed(2), currency: quote, raw: accounts });
    }
    const accounts = await this._accounts();
    return mappers.toFunds(accounts, await this._priceMap(accounts));
  }

  async history() {
    if (this._oauth) return []; // v2 transaction history is per-wallet — skipped
    const data = await this.http.request(config.ENDPOINTS.LIST_ORDERS, { query: { limit: 100 }, category: 'nonTrading', operation: 'history' });
    return ((data && data.orders) || []).filter((o) => String(o.status).toUpperCase() === 'FILLED').map(mappers.toOrder).filter(Boolean)
      .map((o) => normalize.trade({ orderId: o.orderId, symbol: o.symbol, exchange: 'CRYPTO', side: o.side, qty: o.filledQty, price: o.averagePrice, tradedAt: o.updatedAt, raw: o.raw }));
  }

  async quotes(instruments = []) {
    if (!Array.isArray(instruments) || !instruments.length) return [];
    const out = await Promise.all(instruments.map(async (x) => {
      const pid = mappers.toProduct(x.symbol);
      const px = this._oauth ? await this._v2Spot(pid) : await this._priceOf(pid);
      if (!px) return null;
      return normalize.quote({ symbol: mappers.fromProduct(pid), exchange: 'CRYPTO', lastPrice: px, close: px });
    }));
    return out.filter(Boolean);
  }

  async marketStatus() {
    const session = marketHours.getCategorySession('CRYPTO');
    return [normalize.marketStatus({ exchange: 'CRYPTO', state: session.state, isOpen: session.isOpen, opensAt: session.opensAt, closesAt: session.closesAt, reason: session.reason, timezone: 'UTC' })];
  }
}

module.exports = CoinbaseAdapter;
