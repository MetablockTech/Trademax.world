/**
 * IgAdapter — implements BrokerAdapter for IG Markets (forex/CFD, A-book).
 * Resolves the epic from the symbol via IG's markets search (cached). Live
 * updates via IG's Lightstreamer stream are deferred → polling reconciliation.
 */
const BrokerAdapter = require('../base/BrokerAdapter');
const IgHttpClient = require('./IgHttpClient');
const config = require('./config');
const mappers = require('./mappers');
const resolver = require('./SymbolResolver');
const normalize = require('../base/normalize');
const marketHours = require('../../services/marketHours');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const { CAPABILITY, ORDER_STATUS } = require('../constants');

const BROKER = 'IG';

class IgAdapter extends BrokerAdapter {
  constructor(ctx = {}) {
    super({ ...ctx, broker: BROKER });
    this.http = new IgHttpClient({ credentials: this.credentials, userId: this.userId, requestId: ctx.requestId, logger: this.logger });
  }

  capabilities() {
    return {
      [CAPABILITY.PLACE_ORDER]: true, [CAPABILITY.MODIFY_ORDER]: false, [CAPABILITY.CANCEL_ORDER]: true,
      [CAPABILITY.POSITIONS]: true, [CAPABILITY.HOLDINGS]: false, [CAPABILITY.FUNDS]: true,
      [CAPABILITY.ORDERS]: true, [CAPABILITY.HISTORY]: true, [CAPABILITY.QUOTES]: false, [CAPABILITY.MARKET_STATUS]: true,
      [CAPABILITY.ORDER_STREAM]: false, [CAPABILITY.TICK_STREAM]: false, [CAPABILITY.OAUTH]: false,
    };
  }

  async connect() { await this.funds(); this._connected = true; return { connected: true, broker: BROKER }; }
  async disconnect() { this._connected = false; }

  /** symbol → IG epic (cached). Picks the tradable currency market. */
  async _epic(symbol) {
    const cached = resolver.cacheGet(symbol);
    if (cached) return cached;
    const { data } = await this.http.request(config.ENDPOINTS.MARKETS_SEARCH, { category: 'nonTrading', operation: 'marketsSearch', query: { searchTerm: symbol } });
    const markets = (data && data.markets) || [];
    const norm = String(symbol).toUpperCase().replace(/[^A-Z0-9]/g, '');
    const pick = markets.find((m) => String(m.instrumentType || '').toUpperCase() === 'CURRENCIES' && String(m.epic || '').toUpperCase().includes(norm) && (m.expiry === '-' || !m.expiry))
      || markets.find((m) => String(m.epic || '').toUpperCase().includes(norm))
      || markets[0];
    if (!pick || !pick.epic) throw new BrokerError(ERROR_CODE.SYMBOL_NOT_FOUND, `IG has no market for "${symbol}".`, { broker: BROKER, details: { symbol } });
    resolver.cacheSet(symbol, pick.epic);
    return pick.epic;
  }

  async placeOrder(req) {
    const epic = req.securityId || await this._epic(req.symbol);
    const body = mappers.toPlaceOrderBody(req, epic, req.currencyCode);
    const { data } = await this.http.request(config.ENDPOINTS.PLACE_POSITION, { body, category: 'order', operation: 'placeOrder', clientOrderId: req.clientOrderId });
    const dealRef = data && data.dealReference;
    if (!dealRef) throw new BrokerError(ERROR_CODE.BROKER_REJECTED, 'IG did not return a deal reference.', { broker: BROKER });
    // The deal confirms asynchronously; the reconciler resolves the final dealId.
    return normalize.orderAck({ success: true, broker: BROKER, orderId: dealRef, clientOrderId: req.clientOrderId, status: ORDER_STATUS.BROKER_ACCEPTED, message: 'Order submitted to IG', raw: data });
  }

  async modifyOrder() { throw BrokerError.unsupported('modifyOrder', BROKER); }

  async cancelOrder(req) {
    if (!req.orderId) throw BrokerError.validation('orderId (dealId) is required.', null, BROKER);
    // Cancel a working (pending) order by dealId.
    const { data } = await this.http.request(config.ENDPOINTS.DELETE_WORKING, { params: { dealId: req.orderId }, category: 'order', operation: 'cancelOrder', clientOrderId: req.clientOrderId });
    return normalize.orderAck({ success: true, broker: BROKER, orderId: (data && data.dealReference) || req.orderId, clientOrderId: req.clientOrderId, status: ORDER_STATUS.CANCELLED, message: 'Cancellation submitted', raw: data });
  }

  async orders(filter = {}) {
    const { data } = await this.http.request(config.ENDPOINTS.WORKING_ORDERS, { category: 'nonTrading', operation: 'workingOrders' });
    let list = ((data && data.workingOrders) || []).map(mappers.toWorkingOrder).filter(Boolean);
    if (filter.orderId) list = list.filter((o) => String(o.orderId) === String(filter.orderId));
    return list;
  }

  async positions() {
    const { data } = await this.http.request(config.ENDPOINTS.POSITIONS, { category: 'nonTrading', operation: 'positions' });
    return ((data && data.positions) || []).map(mappers.toPosition).filter(Boolean);
  }

  async holdings() { return []; }

  async funds() {
    const { data } = await this.http.request(config.ENDPOINTS.ACCOUNTS, { category: 'nonTrading', operation: 'funds' });
    const accounts = (data && data.accounts) || [];
    const acct = accounts.find((a) => a.preferred) || accounts[0];
    return mappers.toFunds(acct);
  }

  async history() {
    const { data } = await this.http.request(config.ENDPOINTS.ACTIVITY, { category: 'nonTrading', operation: 'activity', query: { from: new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 19) } });
    // Activity → best-effort normalized trades.
    return ((data && data.activities) || []).filter((a) => a.type === 'POSITION').map((a) => normalize.trade({ orderId: a.dealId, symbol: (a.marketName || '').toUpperCase(), exchange: 'FOREX', tradedAt: a.date, raw: a })).filter(Boolean);
  }

  async marketStatus() {
    const session = marketHours.getCategorySession('FOREX');
    return [normalize.marketStatus({ exchange: 'FOREX', state: session.state, isOpen: session.isOpen, opensAt: session.opensAt, closesAt: session.closesAt, reason: session.reason, timezone: 'UTC' })];
  }
}

module.exports = IgAdapter;
