/**
 * Shared error classification for Indian broker APIs.
 *
 * Every Indian broker rejects orders for the same handful of reasons — expired
 * session, short margin, bad lot size, price outside the circuit, market shut —
 * and each one phrases them in its own English. Left to itself every adapter
 * grows a near-identical regex table that drifts apart over time, so the table
 * lives here once and each broker contributes only what is genuinely its own
 * (an error-code map, a different body shape).
 *
 * Usage from a broker's errors.js:
 *
 *   const { makeErrorMapper } = require('../base/errorRules');
 *   module.exports = makeErrorMapper({
 *     broker: 'UPSTOX',
 *     extract: (body) => ({ code: ..., message: ... }),
 *     codeMap: { UDAPI100038: ERROR_CODE.VALIDATION_ERROR },
 *   });
 */
const { BrokerError, ERROR_CODE } = require('./BrokerError');

/**
 * Ordered — the FIRST match wins, so narrow patterns sit above broad ones.
 * (A message like "invalid session token" must classify as INVALID_TOKEN, not
 * as the much broader VALIDATION_ERROR "invalid input" rule at the bottom.)
 */
const INDIAN_MESSAGE_RULES = [
  { re: /session\s*expired|invalid\s*session|session\s*key|not\s*logged\s*in|invalid\s*token|token\s*(is\s*)?(expired|invalid)/i, code: ERROR_CODE.INVALID_TOKEN },
  { re: /invalid\s*(user|uid|password|pwd|credential|api[\s_-]*key)|login\s*fail|authentication\s*fail|wrong\s*password|unauthenticated/i, code: ERROR_CODE.INVALID_TOKEN },
  { re: /\b(2fa|totp|otp)\b|factor2/i, code: ERROR_CODE.INVALID_TOKEN },
  { re: /not\s*(authoriz|permit|allow|subscrib)|unauthoriz|forbidden|no\s*access|account\s*blocked|segment\s*not\s*(enabled|active)/i, code: ERROR_CODE.BROKER_UNAUTHORIZED },
  { re: /insufficient|shortfall|margin\s*(shortage|not|required)|inadequate|fund|balance|cash\s*shortage/i, code: ERROR_CODE.MARGIN_ERROR },
  { re: /quantity|lot\s*size|freeze|\bqty\b|multiple\s*of|market\s*lot/i, code: ERROR_CODE.QUANTITY_ERROR },
  { re: /price|tick\s*size|circuit|\bdpr\b|price\s*band|out\s*of\s*range/i, code: ERROR_CODE.PRICE_ERROR },
  { re: /market\s*(is\s*)?(closed|not\s*open)|outside\s*(the\s*)?market|trading\s*(is\s*)?not\s*allowed|after\s*market|session\s*not\s*(open|started)/i, code: ERROR_CODE.MARKET_CLOSED },
  { re: /holiday|exchange\s*(is\s*)?(closed|down|not\s*available)/i, code: ERROR_CODE.EXCHANGE_CLOSED },
  { re: /order\s*(not\s*found|does\s*not\s*exist|already\s*(cancel|execut))|invalid\s*order\s*(id|number)/i, code: ERROR_CODE.ORDER_NOT_FOUND },
  { re: /duplicate/i, code: ERROR_CODE.DUPLICATE_ORDER },
  { re: /rate\s*limit|too\s*many\s*request|throttl/i, code: ERROR_CODE.RATE_LIMIT },
  { re: /(scrip|symbol|instrument|token|contract).*(not\s*found|invalid|does\s*not\s*exist)|invalid\s*(scrip|symbol|instrument)/i, code: ERROR_CODE.SYMBOL_NOT_FOUND },
  { re: /timed?\s*out|timeout/i, code: ERROR_CODE.TIMEOUT },
  { re: /invalid\s*(input|request|parameter|argument)|mandatory|missing\s*(field|parameter)|bad\s*request|validation/i, code: ERROR_CODE.VALIDATION_ERROR },
];

/** HTTP status → code, used only when the message says nothing useful. */
const DEFAULT_STATUS_MAP = {
  400: ERROR_CODE.VALIDATION_ERROR,
  401: ERROR_CODE.INVALID_TOKEN,
  403: ERROR_CODE.BROKER_UNAUTHORIZED,
  404: ERROR_CODE.ORDER_NOT_FOUND,
  408: ERROR_CODE.TIMEOUT,
  429: ERROR_CODE.RATE_LIMIT,
  500: ERROR_CODE.BROKER_OFFLINE,
  502: ERROR_CODE.BROKER_OFFLINE,
  503: ERROR_CODE.BROKER_OFFLINE,
  504: ERROR_CODE.TIMEOUT,
};

/** Default body reader — covers the shapes most Indian REST APIs use. */
function defaultExtract(body) {
  if (!body || typeof body !== 'object') return { code: null, message: null };
  // { errors: [{ errorCode, message }] } — Upstox, and several others.
  if (Array.isArray(body.errors) && body.errors.length) {
    const e = body.errors[0];
    return { code: e.errorCode || e.error_code || e.code || null, message: e.message || e.errorMessage || null };
  }
  return {
    code: body.errorCode || body.error_code || body.code || null,
    message: body.message || body.errorMessage || body.emsg || body.error_description || body.error || body.status_message || null,
  };
}

/** Classify a message against the shared rule table. */
function classifyMessage(message) {
  if (!message) return null;
  const rule = INDIAN_MESSAGE_RULES.find((r) => r.re.test(message));
  return rule ? rule.code : null;
}

/**
 * Build a broker's `fromResponse(status, body, meta)` mapper.
 *
 * Resolution order is deliberate: a broker's OWN error code is the most
 * reliable signal, the human message is next, and the HTTP status is the last
 * resort (many Indian APIs return 200 for business rejections).
 *
 * @param {object}   opts
 * @param {string}   opts.broker
 * @param {function} [opts.extract]   (body) => { code, message }
 * @param {object}   [opts.codeMap]   broker error code → ERROR_CODE
 * @param {Array}    [opts.rules]     extra rules, tried BEFORE the shared table
 * @param {object}   [opts.statusMap] overrides for DEFAULT_STATUS_MAP
 */
function makeErrorMapper({ broker, extract = defaultExtract, codeMap = {}, rules = [], statusMap = {} } = {}) {
  const statuses = { ...DEFAULT_STATUS_MAP, ...statusMap };

  function fromResponse(status, body, meta = {}) {
    const { code: brokerCode, message } = extract(body) || {};

    let code = brokerCode ? codeMap[brokerCode] || codeMap[String(brokerCode).toUpperCase()] : null;
    if (!code && message) {
      const own = rules.find((r) => r.re.test(message));
      code = own ? own.code : classifyMessage(message);
    }
    if (!code) code = statuses[status] || (status >= 500 ? ERROR_CODE.BROKER_OFFLINE : ERROR_CODE.BROKER_REJECTED);

    // Never surface an HTML error page or a wall of text as the user message.
    const useMsg = message && message.length < 300 && !/^\s*<|<html/i.test(message);
    return new BrokerError(code, useMsg ? message : null, {
      // One mapper can serve several brokers (the Noren engine does), so a
      // per-call broker always wins over the one bound at build time.
      broker: meta.broker || broker,
      details: {
        brokerCode: brokerCode || null,
        brokerMessage: message || null,
        ...(meta.operation ? { operation: meta.operation } : {}),
      },
    });
  }

  return { fromResponse, extract };
}

module.exports = {
  makeErrorMapper,
  classifyMessage,
  defaultExtract,
  INDIAN_MESSAGE_RULES,
  DEFAULT_STATUS_MAP,
};
