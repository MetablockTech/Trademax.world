/**
 * IgHttpClient — outbound HTTP for IG Markets.
 * Session-token auth: X-IG-API-KEY + CST + X-SECURITY-TOKEN headers (the last
 * two are captured from POST /session response headers at connect and stored).
 * brokerClientId = "<env>|<accountId>". No retries/rate-limiting (queue owns).
 */
const config = require('./config');
const igErrors = require('./errors');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const audit = require('../../services/broker/brokerAudit.service');

const BROKER = 'IG';

function parseAccount(brokerClientId) {
  const raw = String(brokerClientId || '');
  const [env, ...rest] = raw.includes('|') ? raw.split('|') : ['demo', raw];
  return { env: env || 'demo', accountId: rest.join('|') || null };
}

class IgHttpClient {
  constructor({ credentials, userId, requestId, logger } = {}) {
    if (!credentials || !credentials.apiKey) throw new BrokerError(ERROR_CODE.NOT_CONNECTED, 'IG API key missing.', { broker: BROKER });
    Object.defineProperty(this, '_creds', { value: credentials, enumerable: false });
    const { env, accountId } = parseAccount(credentials.brokerClientId);
    this.env = env; this.accountId = accountId;
    this.userId = userId || null; this.requestId = requestId || null;
    this.logger = logger || require('../../utils/logger');
  }

  _url(path, params) {
    let p = path;
    if (params) for (const [k, v] of Object.entries(params)) p = p.replace(`:${k}`, encodeURIComponent(String(v)));
    return `${config.baseFor(this.env)}${p}`;
  }

  /**
   * @param {object} endpoint  { method, path, version }
   * @param {object} opts       { body, query, params, category, operation, session (bool) }
   * @returns {Promise<{ data, headers }>}  headers exposed so /session can read CST tokens
   */
  async request(endpoint, opts = {}) {
    const operation = opts.operation || `${endpoint.method} ${endpoint.path}`;
    const category = opts.category || 'default';
    const timeoutMs = opts.timeoutMs || config.TIMEOUTS[category] || config.TIMEOUTS.default;

    let url = this._url(endpoint.path, opts.params);
    if (opts.query && Object.keys(opts.query).length) {
      const qs = new URLSearchParams(Object.entries(opts.query).filter(([, v]) => v != null)).toString();
      if (qs) url += `?${qs}`;
    }

    const headers = {
      'X-IG-API-KEY': this._creds.apiKey, Version: endpoint.version || '1',
      'Content-Type': 'application/json; charset=UTF-8', Accept: 'application/json; charset=UTF-8',
    };
    // Session tokens on every call except the login itself.
    if (!opts.session) {
      if (this._creds.accessToken) headers.CST = this._creds.accessToken;
      if (this._creds.refreshToken) headers['X-SECURITY-TOKEN'] = this._creds.refreshToken;
    }
    // IG expresses "DELETE with body" as a POST carrying `_method: DELETE`.
    let method = endpoint.method;
    if (method === 'DELETE' && opts.body !== undefined) { method = 'POST'; headers._method = 'DELETE'; }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const startedAt = Date.now();
    let res; let text = '';
    try {
      res = await fetch(url, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined, signal: controller.signal });
      text = await res.text();
    } catch (err) {
      clearTimeout(timer);
      const e = controller.signal.aborted
        ? new BrokerError(ERROR_CODE.TIMEOUT, `IG did not respond within ${timeoutMs}ms.`, { broker: BROKER, details: { operation } })
        : BrokerError.from(err, BROKER);
      audit.log({ userId: this.userId, broker: BROKER, stage: audit.STAGE.BROKER, action: operation, level: 'error', requestId: this.requestId, clientOrderId: opts.clientOrderId || null, message: e.message, durationMs: Date.now() - startedAt, success: false });
      throw e;
    }
    clearTimeout(timer);

    let body = null;
    if (text) { try { body = JSON.parse(text); } catch (_) { body = { raw: text.slice(0, 400) }; } }
    const ok = res.ok;
    audit.log({ userId: this.userId, broker: BROKER, stage: audit.STAGE.BROKER, action: operation, level: ok ? 'info' : 'warn', requestId: this.requestId, clientOrderId: opts.clientOrderId || null, httpStatus: res.status, durationMs: Date.now() - startedAt, success: ok, payload: { url: endpoint.path, request: opts.body || opts.query || null } });

    if (!ok) throw igErrors.fromResponse(res.status, body, { operation });
    return { data: body, headers: res.headers };
  }
}

module.exports = IgHttpClient;
module.exports.parseAccount = parseAccount;
