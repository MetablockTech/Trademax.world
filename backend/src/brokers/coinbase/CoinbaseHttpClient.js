/**
 * CoinbaseHttpClient — the single outbound HTTP surface for Coinbase Advanced
 * Trade v3. Every request is signed: CB-ACCESS-SIGN = hex HMAC-SHA256 over
 * `timestamp + METHOD + requestPath + body`, keyed by the API secret. The API
 * key rides in CB-ACCESS-KEY; the secret only ever signs. No retries/limits
 * (the queue owns those).
 */
const crypto = require('crypto');
const config = require('./config');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const audit = require('../../services/broker/brokerAudit.service');

const BROKER = 'COINBASE';

const STATUS_MAP = { 401: ERROR_CODE.INVALID_TOKEN, 403: ERROR_CODE.BROKER_UNAUTHORIZED, 429: ERROR_CODE.RATE_LIMIT, 404: ERROR_CODE.ORDER_NOT_FOUND };
const MSG_RULES = [
  { re: /insufficient|not enough|balance/i, code: ERROR_CODE.MARGIN_ERROR },
  { re: /size|min.*(size|funds)|too small|too large|increment/i, code: ERROR_CODE.QUANTITY_ERROR },
  { re: /price|tick/i, code: ERROR_CODE.PRICE_ERROR },
  { re: /unknown product|invalid product|product.*not/i, code: ERROR_CODE.SYMBOL_NOT_FOUND },
  { re: /unauthor|api key|signature|permission|invalid.*credential/i, code: ERROR_CODE.INVALID_TOKEN },
  { re: /order.*not found|unknown order/i, code: ERROR_CODE.ORDER_NOT_FOUND },
];

function toError(status, body, operation) {
  const msg = (body && (body.message || body.error_response?.message || body.error || (body.errors && body.errors[0] && body.errors[0].message))) || null;
  let code = null;
  if (msg) { const r = MSG_RULES.find((x) => x.re.test(msg)); if (r) code = r.code; }
  if (!code) code = STATUS_MAP[status] || (status >= 500 ? ERROR_CODE.BROKER_OFFLINE : ERROR_CODE.BROKER_REJECTED);
  const useMsg = msg && msg.length < 300 && !/^\s*<|html/i.test(msg);
  return new BrokerError(code, useMsg ? `Coinbase: ${msg}` : null, { broker: BROKER, details: { brokerMessage: msg, operation } });
}

class CoinbaseHttpClient {
  constructor({ credentials, userId, requestId, logger } = {}) {
    // apiKey = Coinbase API key name, accessToken = the API secret (signs).
    if (!credentials || !credentials.apiKey || !credentials.accessToken) {
      throw new BrokerError(ERROR_CODE.NOT_CONNECTED, 'Coinbase API key/secret missing.', { broker: BROKER });
    }
    Object.defineProperty(this, '_creds', { value: credentials, enumerable: false });
    this.userId = userId || null;
    this.requestId = requestId || null;
    this.logger = logger || require('../../utils/logger');
  }

  _sign(timestamp, method, requestPath, body) {
    const msg = `${timestamp}${method}${requestPath}${body || ''}`;
    return crypto.createHmac('sha256', this._creds.accessToken).update(msg).digest('hex');
  }

  async request(endpoint, opts = {}) {
    const { method } = endpoint;
    const operation = opts.operation || `${method} ${endpoint.path}`;
    const category = opts.category || 'default';
    const timeoutMs = opts.timeoutMs || config.TIMEOUTS[category] || config.TIMEOUTS.default;

    let path = endpoint.path;
    if (opts.params) for (const [k, v] of Object.entries(opts.params)) path = path.replace(`:${k}`, encodeURIComponent(String(v)));
    let requestPath = path;
    if (opts.query && Object.keys(opts.query).length) {
      const qs = new URLSearchParams(Object.entries(opts.query).filter(([, v]) => v != null && v !== '').map(([k, v]) => [k, String(v)])).toString();
      if (qs) requestPath += `?${qs}`;
    }
    const bodyStr = opts.body !== undefined ? JSON.stringify(opts.body) : '';
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const sign = this._sign(timestamp, method, requestPath, bodyStr);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const startedAt = Date.now();
    let res; let text = '';
    try {
      res = await fetch(`${config.baseFor()}${requestPath}`, {
        method,
        headers: {
          'CB-ACCESS-KEY': this._creds.apiKey,
          'CB-ACCESS-SIGN': sign,
          'CB-ACCESS-TIMESTAMP': timestamp,
          'Content-Type': 'application/json', Accept: 'application/json',
        },
        body: bodyStr || undefined,
        signal: controller.signal,
      });
      text = await res.text();
    } catch (err) {
      clearTimeout(timer);
      const e = controller.signal.aborted
        ? new BrokerError(ERROR_CODE.TIMEOUT, `Coinbase did not respond within ${timeoutMs}ms.`, { broker: BROKER, details: { operation } })
        : BrokerError.from(err, BROKER);
      audit.log({ userId: this.userId, broker: BROKER, stage: audit.STAGE.BROKER, action: operation, level: 'error', requestId: this.requestId, clientOrderId: opts.clientOrderId || null, message: e.message, durationMs: Date.now() - startedAt, success: false });
      throw e;
    }
    clearTimeout(timer);

    let body = null;
    if (text) { try { body = JSON.parse(text); } catch (_) { body = { raw: text.slice(0, 400) }; } }
    const durationMs = Date.now() - startedAt;
    const ok = res.ok;
    audit.log({
      userId: this.userId, broker: BROKER, stage: audit.STAGE.BROKER, action: operation,
      level: ok ? 'info' : 'warn', requestId: this.requestId, clientOrderId: opts.clientOrderId || null,
      httpStatus: res.status, durationMs, success: ok, payload: { url: path, request: opts.body || opts.query || null },
    });

    if (!ok) throw toError(res.status, body, operation);
    return body;
  }
}

module.exports = CoinbaseHttpClient;
