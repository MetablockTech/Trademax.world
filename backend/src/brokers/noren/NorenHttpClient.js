/**
 * NorenHttpClient — the single outbound HTTP surface for every Noren broker.
 *
 * Handles the three things that make Noren unlike the other adapters:
 *   1. Every call is POST with a form body `jData=<json>&jKey=<sessionToken>`.
 *   2. Success lives in the BODY (`stat`), not the HTTP status — an HTTP 200
 *      can carry a rejected order, an expired session or a bad symbol.
 *   3. An EMPTY collection is reported as an ERROR (`stat:'Not_Ok',
 *      emsg:'no data'`). Treating that as a failure would make "no open
 *      positions" surface as a red error banner on the portfolio screen, so
 *      list reads pass `allowEmpty` and get `[]` instead.
 *
 * No retries or rate limiting here — the OrderQueue and RateLimiter own that,
 * exactly as in the Kite/Dhan clients.
 */
const config = require('./config');
const norenErrors = require('./errors');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const audit = require('../../services/broker/brokerAudit.service');

// Noren's way of saying "the query succeeded and matched nothing".
const NO_DATA_RE = /^\s*(no\s*data|no\s*record|not?\s*any\s*data)/i;

class NorenHttpClient {
  /**
   * @param {object}  opts
   * @param {string}  opts.broker      broker code (SHOONYA / FLATTRADE / …)
   * @param {object}  opts.credentials decrypted creds — needs { accessToken, brokerClientId }
   * @param {boolean} [opts.allowUnauthenticated] login calls have no session yet
   */
  constructor({ broker, credentials, userId, requestId, logger, allowUnauthenticated = false } = {}) {
    if (!broker) throw new Error('NorenHttpClient: broker code is required');
    if (!allowUnauthenticated && (!credentials || !credentials.accessToken)) {
      throw new BrokerError(ERROR_CODE.NOT_CONNECTED, `${broker} session token missing.`, { broker });
    }
    this.broker = broker;
    this.transport = config.forBroker(broker);
    Object.defineProperty(this, '_creds', { value: credentials || {}, enumerable: false });
    this.userId = userId || null;
    this.requestId = requestId || null;
    this.logger = logger || require('../../utils/logger');
  }

  /**
   * Noren needs TWO identifiers on nearly every payload. The connection record
   * has only four encrypted credential slots, so `uid` (login id) lives in
   * brokerClientId and `actid` (account id) in apiKey — see the class comment
   * on NorenAuthProvider. They hold the same value for most retail accounts.
   */
  get uid() {
    return this._creds.brokerClientId || this._creds.userId || null;
  }

  get actid() {
    return this._creds.apiKey || this.uid;
  }

  /**
   * @param {object} endpoint      one of config.ENDPOINTS
   * @param {object} opts
   * @param {object} opts.jData    the JSON payload (jKey is added automatically)
   * @param {string} [opts.jKey]   override the session token (login flow)
   * @param {boolean}[opts.allowEmpty] map Noren's "no data" onto []
   */
  async request(endpoint, opts = {}) {
    const operation = opts.operation || `POST ${endpoint.path}`;
    const category = opts.category || 'default';
    const timeoutMs = opts.timeoutMs || config.TIMEOUTS[category] || config.TIMEOUTS.default;
    const url = `${this.transport.baseUrl}${endpoint.path}`;

    const form = new URLSearchParams();
    form.append('jData', JSON.stringify(opts.jData || {}));
    const jKey = opts.jKey !== undefined ? opts.jKey : this._creds.accessToken;
    if (jKey) form.append('jKey', jKey);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const startedAt = Date.now();
    let res; let text = '';
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: form.toString(),
        signal: controller.signal,
      });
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
    if (text) { try { body = JSON.parse(text); } catch (_) { body = { emsg: text.slice(0, 400) }; } }
    const durationMs = Date.now() - startedAt;

    // List endpoints return a bare ARRAY on success; object endpoints return
    // { stat: 'Ok', ... }. Anything else is a failure to be classified.
    const isArray = Array.isArray(body);
    const ok = res.ok && (isArray || (body && body.stat === 'Ok'));

    if (!ok) {
      const { message } = norenErrors.extract(body);
      // "no data" is an empty result set, not an error.
      if (opts.allowEmpty && message && NO_DATA_RE.test(message)) {
        this._audit({ operation, level: 'info', success: true, httpStatus: res.status, durationMs, payload: { path: endpoint.path, response: { empty: true } } });
        return [];
      }
      this._audit({
        operation, level: 'warn', success: false, httpStatus: res.status, durationMs,
        clientOrderId: opts.clientOrderId,
        payload: { path: endpoint.path, request: _safeRequest(opts.jData), response: body },
      });
      throw norenErrors.fromResponse(res.status, body, { operation, broker: this.broker });
    }

    this._audit({
      operation, level: 'info', success: true, httpStatus: res.status, durationMs,
      clientOrderId: opts.clientOrderId,
      payload: { path: endpoint.path, request: _safeRequest(opts.jData), response: isArray ? { count: body.length } : body },
    });
    return body;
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

/**
 * Strip secrets before a payload reaches the audit log. The login jData carries
 * the hashed password, the app key and the TOTP — none of which may be
 * persisted, even hashed.
 */
function _safeRequest(jData) {
  if (!jData || typeof jData !== 'object') return null;
  const { pwd, appkey, factor2, ...rest } = jData;
  return rest;
}

module.exports = NorenHttpClient;
