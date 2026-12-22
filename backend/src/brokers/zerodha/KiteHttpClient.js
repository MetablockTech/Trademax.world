/**
 * KiteHttpClient — the single outbound HTTP surface for Zerodha Kite Connect.
 * Handles Kite's two quirks: `token <api_key>:<access_token>` auth and
 * form-urlencoded bodies for order writes. No retries/rate-limiting (queue owns).
 */
const config = require('./config');
const kiteErrors = require('./errors');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const audit = require('../../services/broker/brokerAudit.service');

const BROKER = 'ZERODHA';

class KiteHttpClient {
  constructor({ credentials, userId, requestId, logger } = {}) {
    if (!credentials || !credentials.accessToken || !credentials.apiKey) {
      throw new BrokerError(ERROR_CODE.NOT_CONNECTED, 'Zerodha API key / access token missing.', { broker: BROKER });
    }
    Object.defineProperty(this, '_creds', { value: credentials, enumerable: false });
    this.userId = userId || null;
    this.requestId = requestId || null;
    this.logger = logger || require('../../utils/logger');
  }

  _url(path, params) {
    let p = path;
    if (params) for (const [k, v] of Object.entries(params)) p = p.replace(`:${k}`, encodeURIComponent(String(v)));
    return `${config.BASE_URL}${p}`;
  }

  _headers(hasForm) {
    return {
      'X-Kite-Version': config.KITE_VERSION,
      Authorization: `token ${this._creds.apiKey}:${this._creds.accessToken}`,
      Accept: 'application/json',
      ...(hasForm ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    };
  }

  async request(endpoint, opts = {}) {
    const { method } = endpoint;
    const operation = opts.operation || `${method} ${endpoint.path}`;
    const category = opts.category || 'default';
    const timeoutMs = opts.timeoutMs || config.TIMEOUTS[category] || config.TIMEOUTS.default;

    let url = this._url(endpoint.path, opts.params);
    if (opts.query && Object.keys(opts.query).length) {
      const qs = _formEncode(opts.query, true);
      if (qs) url += `?${qs}`;
    }
    const hasForm = opts.form !== undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const startedAt = Date.now();
    let res; let text = '';
    try {
      res = await fetch(url, {
        method, headers: this._headers(hasForm),
        body: hasForm ? _formEncode(opts.form) : undefined,
        signal: controller.signal,
      });
      text = await res.text();
    } catch (err) {
      clearTimeout(timer);
      const e = controller.signal.aborted
        ? new BrokerError(ERROR_CODE.TIMEOUT, `Zerodha did not respond within ${timeoutMs}ms.`, { broker: BROKER, details: { operation } })
        : BrokerError.from(err, BROKER);
      audit.log({ userId: this.userId, broker: BROKER, stage: audit.STAGE.BROKER, action: operation, level: 'error', requestId: this.requestId, clientOrderId: opts.clientOrderId || null, message: e.message, durationMs: Date.now() - startedAt, success: false });
      throw e;
    }
    clearTimeout(timer);

    let body = null;
    if (text) { try { body = JSON.parse(text); } catch (_) { body = { raw: text.slice(0, 400) }; } }
    const durationMs = Date.now() - startedAt;
    const ok = res.ok && body && body.status === 'success';
    audit.log({
      userId: this.userId, broker: BROKER, stage: audit.STAGE.BROKER, action: operation,
      level: ok ? 'info' : 'warn', requestId: this.requestId, clientOrderId: opts.clientOrderId || null,
      httpStatus: res.status, durationMs, success: ok,
      payload: { url: endpoint.path, request: opts.form || opts.query || null, response: ok ? _summ(body.data) : body },
    });

    if (!ok) throw kiteErrors.fromResponse(res.status, body, { operation });
    return body.data;
  }
}

// x-www-form-urlencoded encoder (also used for query strings). Skips null/undef.
function _formEncode(obj, forQuery = false) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(obj || {})) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) v.forEach((x) => sp.append(k, String(x)));
    else sp.append(k, String(v));
  }
  return sp.toString();
}

function _summ(data) {
  if (Array.isArray(data)) return { count: data.length };
  return data;
}

module.exports = KiteHttpClient;
