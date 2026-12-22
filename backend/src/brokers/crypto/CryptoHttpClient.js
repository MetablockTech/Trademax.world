/**
 * CryptoHttpClient — the single outbound HTTP surface for every spec-driven
 * spot-crypto exchange (see exchanges.js).
 *
 * It exists instead of `base/RestClient` because these exchanges sign the
 * request itself, not just its headers: Binance-style appends the signature to
 * the QUERY STRING, and several schemes sign the exact serialized body. Both
 * need control over the bytes that go on the wire, which a headers-only hook
 * cannot give.
 *
 * No retries or rate limiting — the OrderQueue and RateLimiter own those, so
 * behaviour stays uniform with every other broker.
 */
const { SIGNERS, qs } = require('./signers');
const { TIMEOUTS } = require('./exchanges');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const audit = require('../../services/broker/brokerAudit.service');

// HTTP status → normalized code, for exchanges that answer with a bare status.
const STATUS_MAP = {
  401: ERROR_CODE.INVALID_TOKEN,
  403: ERROR_CODE.BROKER_UNAUTHORIZED,
  404: ERROR_CODE.ORDER_NOT_FOUND,
  418: ERROR_CODE.RATE_LIMIT,
  429: ERROR_CODE.RATE_LIMIT,
};

// Message rules are shared: exchanges word rejections differently but the
// CATEGORIES are the same everywhere, and the platform only routes on those.
const MSG_RULES = [
  { re: /insufficient|not enough|balance is too low|no enough/i, code: ERROR_CODE.MARGIN_ERROR },
  { re: /quantity|lot.?size|min.*(notional|amount|size)|too small|too large|step.?size/i, code: ERROR_CODE.QUANTITY_ERROR },
  { re: /price|tick.?size|out of range/i, code: ERROR_CODE.PRICE_ERROR },
  { re: /invalid symbol|unknown symbol|instrument.*(not|invalid)|pair.*not/i, code: ERROR_CODE.SYMBOL_NOT_FOUND },
  // Kraken answers "EAPI:Invalid key" — worth matching explicitly, since
  // otherwise a plainly wrong credential reads as a generic venue rejection.
  { re: /api.?key|invalid key|bad signature|signature|timestamp|nonce|passphrase|permission|unauthor|forbidden|invalid.*(auth|credential)/i, code: ERROR_CODE.INVALID_TOKEN },
  { re: /market.*clos|trading.*(disabled|suspend|halt)|maintenance/i, code: ERROR_CODE.MARKET_CLOSED },
  { re: /order.*(not.*(exist|found))|unknown order/i, code: ERROR_CODE.ORDER_NOT_FOUND },
  { re: /rate limit|too many request|frequency/i, code: ERROR_CODE.RATE_LIMIT },
];

function toError(spec, status, body, operation) {
  const msg = spec.errMsg(body) || null;
  let code = null;
  if (msg) { const r = MSG_RULES.find((x) => x.re.test(msg)); if (r) code = r.code; }
  if (!code) code = STATUS_MAP[status] || (status >= 500 ? ERROR_CODE.BROKER_OFFLINE : ERROR_CODE.BROKER_REJECTED);
  const usable = msg && msg.length < 300 && !/^\s*<|html/i.test(msg);
  return new BrokerError(code, usable ? `${spec.name}: ${msg}` : null, {
    broker: spec.code,
    details: { brokerMessage: msg, operation },
  });
}

class CryptoHttpClient {
  /**
   * @param {object} opts
   * @param {object} opts.spec         entry from exchanges.js
   * @param {object} opts.credentials  { apiKey, accessToken, brokerClientId? }
   */
  constructor({ spec, credentials, userId, requestId, logger } = {}) {
    if (!spec) throw new Error('CryptoHttpClient: spec is required');
    this.spec = spec;
    if (!credentials || !credentials.apiKey || !credentials.accessToken) {
      throw new BrokerError(ERROR_CODE.NOT_CONNECTED, `${spec.name} API key/secret missing.`, { broker: spec.code });
    }
    if (spec.passphrase && !credentials.brokerClientId) {
      throw new BrokerError(ERROR_CODE.NOT_CONNECTED, `${spec.name} API passphrase missing.`, { broker: spec.code });
    }
    // Non-enumerable so credentials never land in a log line or JSON dump.
    Object.defineProperty(this, '_creds', { value: credentials, enumerable: false });
    this.userId = userId || null;
    this.requestId = requestId || null;
    this.logger = logger || require('../../utils/logger');
  }

  /**
   * @param {object} endpoint  { method, path, signed, rpc? } from the spec
   * @param {object} opts      { query, body, ctx, category, operation, clientOrderId }
   */
  async request(endpoint, opts = {}) {
    const spec = this.spec;
    const { method } = endpoint;
    const path = typeof endpoint.path === 'function' ? endpoint.path(opts.ctx || {}) : endpoint.path;
    const operation = opts.operation || `${method} ${path}`;
    const timeoutMs = opts.timeoutMs || TIMEOUTS[opts.category || 'default'] || TIMEOUTS.default;

    let headers = { Accept: 'application/json' };
    let query = qs(opts.query || {});
    let body = null;

    if (endpoint.signed !== false) {
      const sign = SIGNERS[spec.signer];
      if (!sign) throw new BrokerError(ERROR_CODE.INTERNAL_ERROR, `No signer "${spec.signer}" for ${spec.name}.`, { broker: spec.code });
      const signed = sign({
        spec, creds: this._creds, method, path,
        query: opts.query || {}, body: opts.body || null,
        rpcMethod: endpoint.rpc,
      });
      headers = signed.headers;
      query = signed.query;
      body = signed.body;
    } else if (opts.body) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }

    const url = `${spec.base()}${path}${query ? `?${query}` : ''}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const startedAt = Date.now();

    let res; let text = '';
    try {
      res = await fetch(url, { method, headers, body, signal: controller.signal });
      text = await res.text();
    } catch (err) {
      clearTimeout(timer);
      const e = controller.signal.aborted
        ? new BrokerError(ERROR_CODE.TIMEOUT, `${spec.name} did not respond within ${timeoutMs}ms.`, { broker: spec.code, details: { operation } })
        : BrokerError.from(err, spec.code);
      audit.log({
        userId: this.userId, broker: spec.code, stage: audit.STAGE.BROKER, action: operation,
        level: 'error', requestId: this.requestId, clientOrderId: opts.clientOrderId || null,
        message: e.message, durationMs: Date.now() - startedAt, success: false,
      });
      throw e;
    }
    clearTimeout(timer);

    let parsed = null;
    if (text) { try { parsed = JSON.parse(text); } catch (_) { parsed = { raw: text.slice(0, 400) }; } }

    // Most of these return HTTP 200 for a business rejection, so the spec's
    // own success test decides — the status alone would call it a success.
    const ok = res.ok && spec.ok(parsed);
    audit.log({
      userId: this.userId, broker: spec.code, stage: audit.STAGE.BROKER, action: operation,
      level: ok ? 'info' : 'warn', requestId: this.requestId, clientOrderId: opts.clientOrderId || null,
      httpStatus: res.status, durationMs: Date.now() - startedAt, success: ok,
      payload: { url: path, request: opts.query || null },
    });

    if (!ok) throw toError(spec, res.status, parsed, operation);
    return parsed;
  }
}

module.exports = CryptoHttpClient;
