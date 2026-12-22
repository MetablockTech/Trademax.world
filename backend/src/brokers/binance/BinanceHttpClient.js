/**
 * BinanceHttpClient — the single outbound HTTP surface for Binance Spot.
 * Signed requests carry a timestamp + HMAC-SHA256 signature over the query
 * string. The API key rides in the `X-MBX-APIKEY` header, the secret only ever
 * signs (never sent). No retries/rate-limiting (the queue owns those).
 */
const crypto = require('crypto');
const config = require('./config');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const audit = require('../../services/broker/brokerAudit.service');

const BROKER = 'BINANCE';

// Binance error code / HTTP status → normalized code. Binance returns
// { "code": -1121, "msg": "Invalid symbol." } with an HTTP 4xx.
const STATUS_MAP = { 401: ERROR_CODE.INVALID_TOKEN, 403: ERROR_CODE.BROKER_UNAUTHORIZED, 418: ERROR_CODE.RATE_LIMIT, 429: ERROR_CODE.RATE_LIMIT, 404: ERROR_CODE.ORDER_NOT_FOUND };
const MSG_RULES = [
  { re: /insufficient.*balance|not enough/i, code: ERROR_CODE.MARGIN_ERROR },
  { re: /quantity|lot.?size|min.*notional|too small|too large/i, code: ERROR_CODE.QUANTITY_ERROR },
  { re: /price|tick.?size|percent.*price/i, code: ERROR_CODE.PRICE_ERROR },
  { re: /invalid symbol|unknown symbol/i, code: ERROR_CODE.SYMBOL_NOT_FOUND },
  { re: /api.?key|signature|timestamp|recvwindow|permission/i, code: ERROR_CODE.INVALID_TOKEN },
  { re: /market.*closed|trading is disabled|halt/i, code: ERROR_CODE.MARKET_CLOSED },
  { re: /order.*(not exist|does not exist)|unknown order/i, code: ERROR_CODE.ORDER_NOT_FOUND },
];

function toError(status, body, operation) {
  const msg = (body && (body.msg || body.message)) || null;
  let code = null;
  if (msg) { const r = MSG_RULES.find((x) => x.re.test(msg)); if (r) code = r.code; }
  if (!code) code = STATUS_MAP[status] || (status >= 500 ? ERROR_CODE.BROKER_OFFLINE : ERROR_CODE.BROKER_REJECTED);
  const useMsg = msg && msg.length < 300 && !/^\s*<|html/i.test(msg);
  return new BrokerError(code, useMsg ? `Binance: ${msg}` : null, { broker: BROKER, details: { brokerCode: body && body.code, brokerMessage: msg, operation } });
}

class BinanceHttpClient {
  constructor({ credentials, userId, requestId, logger } = {}) {
    // apiKey = Binance API key (header), accessToken = the HMAC secret.
    if (!credentials || !credentials.apiKey || !credentials.accessToken) {
      throw new BrokerError(ERROR_CODE.NOT_CONNECTED, 'Binance API key/secret missing.', { broker: BROKER });
    }
    Object.defineProperty(this, '_creds', { value: credentials, enumerable: false });
    this.userId = userId || null;
    this.requestId = requestId || null;
    this.logger = logger || require('../../utils/logger');
  }

  _sign(query) {
    return crypto.createHmac('sha256', this._creds.accessToken).update(query).digest('hex');
  }

  async request(endpoint, opts = {}) {
    const { method, path } = endpoint;
    const signed = endpoint.signed !== false;
    const operation = opts.operation || `${method} ${path}`;
    const category = opts.category || 'default';
    const timeoutMs = opts.timeoutMs || config.TIMEOUTS[category] || config.TIMEOUTS.default;

    const params = { ...(opts.query || {}) };
    if (signed) { params.timestamp = Date.now(); params.recvWindow = config.RECV_WINDOW; }
    let qs = new URLSearchParams(
      Object.entries(params).filter(([, v]) => v != null && v !== '').map(([k, v]) => [k, String(v)])
    ).toString();
    if (signed) qs += `${qs ? '&' : ''}signature=${this._sign(qs)}`;

    const url = `${config.baseFor()}${path}${qs ? `?${qs}` : ''}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const startedAt = Date.now();
    let res; let text = '';
    try {
      res = await fetch(url, { method, headers: { 'X-MBX-APIKEY': this._creds.apiKey, Accept: 'application/json' }, signal: controller.signal });
      text = await res.text();
    } catch (err) {
      clearTimeout(timer);
      const e = controller.signal.aborted
        ? new BrokerError(ERROR_CODE.TIMEOUT, `Binance did not respond within ${timeoutMs}ms.`, { broker: BROKER, details: { operation } })
        : BrokerError.from(err, BROKER);
      audit.log({ userId: this.userId, broker: BROKER, stage: audit.STAGE.BROKER, action: operation, level: 'error', requestId: this.requestId, clientOrderId: opts.clientOrderId || null, message: e.message, durationMs: Date.now() - startedAt, success: false });
      throw e;
    }
    clearTimeout(timer);

    let body = null;
    if (text) { try { body = JSON.parse(text); } catch (_) { body = { raw: text.slice(0, 400) }; } }
    const durationMs = Date.now() - startedAt;
    const ok = res.ok && !(body && typeof body.code === 'number' && body.code < 0);
    audit.log({
      userId: this.userId, broker: BROKER, stage: audit.STAGE.BROKER, action: operation,
      level: ok ? 'info' : 'warn', requestId: this.requestId, clientOrderId: opts.clientOrderId || null,
      httpStatus: res.status, durationMs, success: ok, payload: { url: path, request: opts.query || null },
    });

    if (!ok) throw toError(res.status, body, operation);
    return body;
  }
}

module.exports = BinanceHttpClient;
