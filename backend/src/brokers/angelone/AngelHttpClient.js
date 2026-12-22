/**
 * AngelHttpClient — the single outbound HTTP surface for Angel One SmartAPI.
 * Auth headers (X-PrivateKey = apiKey, Authorization = Bearer jwt), timeouts,
 * error normalization + redacted audit. No retries/rate-limiting (queue owns
 * those).
 */
const config = require('./config');
const angelErrors = require('./errors');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const audit = require('../../services/broker/brokerAudit.service');

const BROKER = 'ANGEL_ONE';

class AngelHttpClient {
  constructor({ credentials, userId, requestId, logger } = {}) {
    if (!credentials || !credentials.accessToken) {
      throw new BrokerError(ERROR_CODE.NOT_CONNECTED, 'Angel One session token missing.', { broker: BROKER });
    }
    Object.defineProperty(this, '_creds', { value: credentials, enumerable: false });
    this.userId = userId || null;
    this.requestId = requestId || null;
    this.logger = logger || require('../../utils/logger');
  }

  _headers() {
    return {
      ...config.STATIC_HEADERS,
      'X-PrivateKey': this._creds.apiKey || '',
      Authorization: `Bearer ${this._creds.accessToken}`,
    };
  }

  async request(endpoint, opts = {}) {
    const { method, path } = endpoint;
    const operation = opts.operation || `${method} ${path}`;
    const category = opts.category || 'default';
    const timeoutMs = opts.timeoutMs || config.TIMEOUTS[category] || config.TIMEOUTS.default;

    let url = `${config.BASE_URL}${path}`;
    if (opts.query && Object.keys(opts.query).length) {
      const qs = new URLSearchParams(Object.entries(opts.query).filter(([, v]) => v != null)).toString();
      if (qs) url += `?${qs}`;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const startedAt = Date.now();
    let res; let text = '';
    try {
      res = await fetch(url, {
        method, headers: this._headers(),
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: controller.signal,
      });
      text = await res.text();
    } catch (err) {
      clearTimeout(timer);
      const e = controller.signal.aborted
        ? new BrokerError(ERROR_CODE.TIMEOUT, `Angel One did not respond within ${timeoutMs}ms.`, { broker: BROKER, details: { operation } })
        : BrokerError.from(err, BROKER);
      audit.log({ userId: this.userId, broker: BROKER, stage: audit.STAGE.BROKER, action: operation, level: 'error', requestId: this.requestId, clientOrderId: opts.clientOrderId || null, message: e.message, durationMs: Date.now() - startedAt, success: false });
      throw e;
    }
    clearTimeout(timer);

    let body = null;
    if (text) { try { body = JSON.parse(text); } catch (_) { body = { raw: text.slice(0, 400) }; } }
    const durationMs = Date.now() - startedAt;

    // SmartAPI wraps everything in { status: bool, message, errorcode, data }.
    const ok = res.ok && body && (body.status === true || body.status === 'true');
    audit.log({
      userId: this.userId, broker: BROKER, stage: audit.STAGE.BROKER, action: operation,
      level: ok ? 'info' : 'warn', requestId: this.requestId, clientOrderId: opts.clientOrderId || null,
      httpStatus: res.status, durationMs, success: ok,
      payload: { url: path, request: opts.body || null, response: ok ? (Array.isArray(body.data) ? { count: body.data.length } : body.data) : body },
    });

    if (!ok) throw angelErrors.fromResponse(res.status, body, { operation });
    return body.data;
  }
}

module.exports = AngelHttpClient;
