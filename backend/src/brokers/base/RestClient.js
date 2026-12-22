/**
 * RestClient — the shared outbound HTTP surface for JSON/REST brokers.
 *
 * Dhan, Zerodha and Noren each ship their own client because each has a genuine
 * transport quirk (Kite's form bodies, Noren's jData/jKey envelope). The
 * remaining Indian brokers are all "bearer token + JSON REST" and differ only
 * in three details, which is exactly what this class parameterises:
 *
 *   authHeaders(credentials) → the headers that authenticate a request
 *   isSuccess(body, res)     → many return HTTP 200 for a business rejection
 *   unwrap(body)             → the payload usually sits under `data`
 *
 * Everything else — timeouts, abort handling, query building, audit logging,
 * secret-free error reporting — is identical and lives here once.
 *
 * No retries or rate limiting: the OrderQueue and RateLimiter own that, so
 * behaviour stays uniform across every broker.
 */
const { BrokerError, ERROR_CODE } = require('./BrokerError');
const audit = require('../../services/broker/brokerAudit.service');

const DEFAULT_TIMEOUTS = { order: 8000, data: 7000, nonTrading: 10000, default: 10000 };

class RestClient {
  /**
   * @param {object}   opts
   * @param {string}   opts.broker       broker code, for errors + audit
   * @param {string}   opts.baseUrl
   * @param {object}   opts.credentials  decrypted credentials
   * @param {function} opts.authHeaders  (credentials, req) => object, where
   *   `req` is { method, path, payload, body } — `payload` is the exact
   *   serialized body, for brokers that sign the request (ICICI Breeze)
   * @param {object}   opts.errors       module with fromResponse(status, body, meta)
   * @param {function} [opts.isSuccess]  (body, res) => boolean
   * @param {function} [opts.unwrap]     (body) => payload
   * @param {object}   [opts.timeouts]   per-category overrides
   * @param {boolean}  [opts.allowUnauthenticated] for login calls
   */
  constructor({
    broker, baseUrl, credentials, authHeaders, errors,
    isSuccess, unwrap, timeouts, userId, requestId, logger,
    allowUnauthenticated = false, requiredCredential = 'accessToken',
  } = {}) {
    if (!broker) throw new Error('RestClient: broker is required');
    if (!baseUrl) throw new Error(`RestClient(${broker}): baseUrl is required`);
    if (!errors || typeof errors.fromResponse !== 'function') {
      throw new Error(`RestClient(${broker}): an errors module with fromResponse() is required`);
    }
    if (!allowUnauthenticated && !(credentials && credentials[requiredCredential])) {
      throw new BrokerError(ERROR_CODE.NOT_CONNECTED, `${broker} credentials are missing — reconnect the account.`, { broker });
    }

    this.broker = broker;
    this.baseUrl = String(baseUrl).replace(/\/$/, '');
    // Non-enumerable so a stray JSON.stringify/spread of the client cannot
    // serialize the token.
    Object.defineProperty(this, '_creds', { value: credentials || {}, enumerable: false });
    this._authHeaders = authHeaders || (() => ({}));
    this.errors = errors;
    // Default: HTTP 2xx is success. Brokers that signal failure in the body
    // override this.
    this._isSuccess = isSuccess || ((body, res) => res.ok);
    // Default: the payload sits under `data`, falling back to the whole body.
    this._unwrap = unwrap || ((body) => (body && body.data !== undefined ? body.data : body));
    this.timeouts = { ...DEFAULT_TIMEOUTS, ...(timeouts || {}) };
    this.userId = userId || null;
    this.requestId = requestId || null;
    this.logger = logger || require('../../utils/logger');
  }

  get credentials() { return this._creds; }

  /** Substitute `:name` path params. */
  _path(path, params) {
    let p = path;
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        p = p.replace(`:${k}`, encodeURIComponent(String(v)));
      }
    }
    return p;
  }

  /**
   * @param {object} endpoint { method, path }
   * @param {object} opts
   * @param {object} [opts.params]  path params
   * @param {object} [opts.query]   query string values (null/'' dropped)
   * @param {object} [opts.body]    JSON body
   * @param {object} [opts.form]    form-urlencoded body (takes precedence)
   * @param {object} [opts.headers] extra headers for this call
   * @param {string} [opts.category] 'order' | 'data' | 'nonTrading'
   */
  async request(endpoint, opts = {}) {
    const method = endpoint.method || 'GET';
    const operation = opts.operation || `${method} ${endpoint.path}`;
    const category = opts.category || 'default';
    const timeoutMs = opts.timeoutMs || this.timeouts[category] || this.timeouts.default;

    let url = `${this.baseUrl}${this._path(endpoint.path, opts.params)}`;
    if (opts.query && Object.keys(opts.query).length) {
      const qs = _encode(opts.query);
      if (qs) url += `${url.includes('?') ? '&' : '?'}${qs}`;
    }

    const hasForm = opts.form !== undefined;
    const hasBody = opts.body !== undefined;
    // Serialize BEFORE building headers: a broker that signs the request
    // (ICICI Breeze checksums timestamp + body + secret) must hash the exact
    // bytes that go on the wire, so the payload has to exist first.
    const payload = hasForm ? _encode(opts.form) : hasBody ? JSON.stringify(opts.body) : undefined;
    const headers = {
      Accept: 'application/json',
      ...this._authHeaders(this._creds, { method, path: endpoint.path, payload, body: opts.body }),
      ...(hasForm ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
      ...(opts.headers || {}),
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const startedAt = Date.now();
    let res; let text = '';
    try {
      res = await fetch(url, { method, headers, body: payload, signal: controller.signal });
      text = await res.text();
    } catch (err) {
      clearTimeout(timer);
      const e = controller.signal.aborted
        ? new BrokerError(ERROR_CODE.TIMEOUT, `${this.broker} did not respond within ${timeoutMs}ms.`, { broker: this.broker, details: { operation } })
        : BrokerError.from(err, this.broker);
      this._audit({ operation, level: 'error', success: false, message: e.message, durationMs: Date.now() - startedAt, clientOrderId: opts.clientOrderId });
      throw e;
    }
    clearTimeout(timer);

    let body = null;
    if (text) {
      try { body = JSON.parse(text); } catch (_) { body = { message: text.slice(0, 400) }; }
    }
    const durationMs = Date.now() - startedAt;
    const ok = this._isSuccess(body, res);

    this._audit({
      operation,
      level: ok ? 'info' : 'warn',
      success: ok,
      httpStatus: res.status,
      durationMs,
      clientOrderId: opts.clientOrderId,
      payload: {
        path: endpoint.path,
        request: opts.body || opts.form || opts.query || null,
        response: ok ? _summarize(this._unwrap(body)) : body,
      },
    });

    if (!ok) throw this.errors.fromResponse(res.status, body, { operation, broker: this.broker });
    return this._unwrap(body);
  }

  _audit(entry) {
    audit.log({
      userId: this.userId,
      broker: this.broker,
      stage: audit.STAGE.BROKER,
      requestId: this.requestId,
      clientOrderId: entry.clientOrderId || null,
      action: entry.operation,
      level: entry.level,
      success: entry.success,
      httpStatus: entry.httpStatus,
      durationMs: entry.durationMs,
      message: entry.message,
      payload: entry.payload,
    });
  }
}

/** urlencoded encoder for both bodies and query strings. Drops empty values. */
function _encode(obj) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(obj || {})) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) v.forEach((x) => sp.append(k, String(x)));
    else sp.append(k, String(v));
  }
  return sp.toString();
}

/** Keep audit rows small — a 500-row order book is a count, not a dump. */
function _summarize(data) {
  if (Array.isArray(data)) return { count: data.length };
  return data;
}

module.exports = RestClient;
module.exports.DEFAULT_TIMEOUTS = DEFAULT_TIMEOUTS;
