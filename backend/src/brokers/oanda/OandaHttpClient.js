/**
 * OandaHttpClient — the single outbound HTTP surface for OANDA v20.
 * Auth: `Authorization: Bearer <token>`; the account id + environment travel in
 * the stored brokerClientId as "<env>|<accountId>" (so one user can be live and
 * another practice). No retries/rate-limiting (queue owns those).
 */
const config = require('./config');
const oandaErrors = require('./errors');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const audit = require('../../services/broker/brokerAudit.service');

const BROKER = 'OANDA';

/** brokerClientId = "<env>|<accountId>" → { env, accountId }. */
function parseAccount(brokerClientId) {
  const raw = String(brokerClientId || '');
  const [env, ...rest] = raw.includes('|') ? raw.split('|') : ['practice', raw];
  return { env: env || 'practice', accountId: rest.join('|') || raw };
}

class OandaHttpClient {
  constructor({ credentials, userId, requestId, logger } = {}) {
    if (!credentials || !credentials.accessToken) {
      throw new BrokerError(ERROR_CODE.NOT_CONNECTED, 'OANDA API token missing.', { broker: BROKER });
    }
    Object.defineProperty(this, '_creds', { value: credentials, enumerable: false });
    const { env, accountId } = parseAccount(credentials.brokerClientId);
    this.env = env;
    this.accountId = accountId;
    this.userId = userId || null;
    this.requestId = requestId || null;
    this.logger = logger || require('../../utils/logger');
  }

  _url(path, params) {
    let p = path.replace(':accountId', encodeURIComponent(this.accountId));
    if (params) for (const [k, v] of Object.entries(params)) p = p.replace(`:${k}`, encodeURIComponent(String(v)));
    return `${config.baseFor(this.env)}${p}`;
  }

  async request(endpoint, opts = {}) {
    const { method } = endpoint;
    const operation = opts.operation || `${method} ${endpoint.path}`;
    const category = opts.category || 'default';
    const timeoutMs = opts.timeoutMs || config.TIMEOUTS[category] || config.TIMEOUTS.default;

    let url = this._url(endpoint.path, opts.params);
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
        method,
        headers: {
          Authorization: `Bearer ${this._creds.accessToken}`,
          'Content-Type': 'application/json', Accept: 'application/json',
          'Accept-Datetime-Format': 'RFC3339',
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: controller.signal,
      });
      text = await res.text();
    } catch (err) {
      clearTimeout(timer);
      const e = controller.signal.aborted
        ? new BrokerError(ERROR_CODE.TIMEOUT, `OANDA did not respond within ${timeoutMs}ms.`, { broker: BROKER, details: { operation } })
        : BrokerError.from(err, BROKER);
      audit.log({ userId: this.userId, broker: BROKER, stage: audit.STAGE.BROKER, action: operation, level: 'error', requestId: this.requestId, clientOrderId: opts.clientOrderId || null, message: e.message, durationMs: Date.now() - startedAt, success: false });
      throw e;
    }
    clearTimeout(timer);

    let body = null;
    if (text) { try { body = JSON.parse(text); } catch (_) { body = { raw: text.slice(0, 400) }; } }
    const durationMs = Date.now() - startedAt;
    // OANDA uses HTTP status; a 2xx with an orderRejectTransaction is still a reject.
    const rejected = body && (body.orderRejectTransaction || body.orderCancelRejectTransaction);
    const ok = res.ok && !rejected;
    audit.log({
      userId: this.userId, broker: BROKER, stage: audit.STAGE.BROKER, action: operation,
      level: ok ? 'info' : 'warn', requestId: this.requestId, clientOrderId: opts.clientOrderId || null,
      httpStatus: res.status, durationMs, success: ok,
      payload: { url: endpoint.path, request: opts.body || opts.query || null },
    });

    if (!ok) throw oandaErrors.fromResponse(res.status, body, { operation });
    return body;
  }
}

module.exports = OandaHttpClient;
module.exports.parseAccount = parseAccount;
