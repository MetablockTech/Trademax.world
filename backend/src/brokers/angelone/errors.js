/**
 * Angel One → normalized error translation. Every Angel failure string dies
 * here; outside this file only ERROR_CODE values are seen.
 */
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');

const BROKER = 'ANGEL_ONE';

// SmartAPI documented error codes (AB1xxx / AG8xxx families).
const CODE_MAP = {
  AG8001: ERROR_CODE.INVALID_TOKEN,    // Invalid Token
  AG8002: ERROR_CODE.TOKEN_EXPIRED,    // Token Expired
  AG8003: ERROR_CODE.INVALID_TOKEN,    // Token missing
  AB1004: ERROR_CODE.BROKER_OFFLINE,   // Something Went Wrong
  AB1007: ERROR_CODE.INVALID_TOKEN,    // AMX Error / auth
  AB1008: ERROR_CODE.BROKER_REJECTED,  // Invalid Order params
  AB2000: ERROR_CODE.BROKER_REJECTED,  // OMS reject
  AB1002: ERROR_CODE.VALIDATION_ERROR,
};

const MESSAGE_RULES = [
  { re: /insufficient|margin|funds|balance/i, code: ERROR_CODE.MARGIN_ERROR },
  { re: /quantity|lot size|freeze|qty/i, code: ERROR_CODE.QUANTITY_ERROR },
  { re: /price|tick|circuit|range/i, code: ERROR_CODE.PRICE_ERROR },
  { re: /market.*(closed|not open)|outside.*hours|session/i, code: ERROR_CODE.MARKET_CLOSED },
  { re: /holiday|exchange.*(closed|down)/i, code: ERROR_CODE.EXCHANGE_CLOSED },
  { re: /invalid token|token.*expired|unauthor|invalid session|jwt/i, code: ERROR_CODE.INVALID_TOKEN },
  { re: /rate limit|too many|throttl|access denied because of exceeding/i, code: ERROR_CODE.RATE_LIMIT },
  { re: /order.*not found|invalid order/i, code: ERROR_CODE.ORDER_NOT_FOUND },
  { re: /duplicate|already/i, code: ERROR_CODE.DUPLICATE_ORDER },
  { re: /invalid totp|totp|invalid.*(pin|password)|invalid credential/i, code: ERROR_CODE.INVALID_TOKEN },
];

const STATUS_MAP = { 400: ERROR_CODE.VALIDATION_ERROR, 401: ERROR_CODE.INVALID_TOKEN, 403: ERROR_CODE.BROKER_UNAUTHORIZED, 404: ERROR_CODE.ORDER_NOT_FOUND, 429: ERROR_CODE.RATE_LIMIT, 500: ERROR_CODE.BROKER_OFFLINE, 502: ERROR_CODE.BROKER_OFFLINE, 503: ERROR_CODE.BROKER_OFFLINE, 504: ERROR_CODE.TIMEOUT };

function extract(body) {
  if (!body || typeof body !== 'object') return { code: null, message: null };
  return {
    code: body.errorcode || body.errorCode || null,
    message: body.message || body.errorMessage || body.data?.message || null,
  };
}

function fromResponse(status, body, meta = {}) {
  const { code: brokerCode, message } = extract(body);
  let code = brokerCode ? CODE_MAP[brokerCode] : null;
  if (!code && message) { const r = MESSAGE_RULES.find((x) => x.re.test(message)); if (r) code = r.code; }
  if (!code) code = STATUS_MAP[status] || (status >= 500 ? ERROR_CODE.BROKER_OFFLINE : ERROR_CODE.BROKER_REJECTED);
  const useMsg = message && message.length < 300 && !/^\s*<|html/i.test(message);
  return new BrokerError(code, useMsg ? message : null, {
    broker: BROKER,
    details: { brokerCode: brokerCode || null, brokerMessage: message || null, ...(meta.operation ? { operation: meta.operation } : {}) },
  });
}

module.exports = { fromResponse, extract };
