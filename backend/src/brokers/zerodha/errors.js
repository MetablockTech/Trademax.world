/**
 * Zerodha (Kite) → normalized error translation.
 * Kite returns { status: "error", error_type, message } with an HTTP status.
 */
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');

const BROKER = 'ZERODHA';

// Kite error_type → normalized code.
const TYPE_MAP = {
  TokenException: ERROR_CODE.INVALID_TOKEN,
  PermissionException: ERROR_CODE.BROKER_UNAUTHORIZED,
  UserException: ERROR_CODE.BROKER_UNAUTHORIZED,
  OrderException: ERROR_CODE.BROKER_REJECTED,
  InputException: ERROR_CODE.VALIDATION_ERROR,
  MarginException: ERROR_CODE.MARGIN_ERROR,
  NetworkException: ERROR_CODE.BROKER_OFFLINE,
  DataException: ERROR_CODE.BROKER_OFFLINE,
  GeneralException: ERROR_CODE.INTERNAL_ERROR,
};

const MESSAGE_RULES = [
  { re: /insufficient|margin|funds|balance/i, code: ERROR_CODE.MARGIN_ERROR },
  { re: /quantity|lot|freeze|qty|multiple/i, code: ERROR_CODE.QUANTITY_ERROR },
  { re: /price|tick|circuit|dpr|range/i, code: ERROR_CODE.PRICE_ERROR },
  { re: /market.*(closed|not open)|outside.*hours|trading.*not.*allowed/i, code: ERROR_CODE.MARKET_CLOSED },
  { re: /holiday|exchange.*(closed|down)/i, code: ERROR_CODE.EXCHANGE_CLOSED },
  { re: /token|api_key|access_token|unauthor|session|expired/i, code: ERROR_CODE.INVALID_TOKEN },
  { re: /rate limit|too many|throttl/i, code: ERROR_CODE.RATE_LIMIT },
  { re: /order.*not found|invalid order/i, code: ERROR_CODE.ORDER_NOT_FOUND },
];

const STATUS_MAP = { 400: ERROR_CODE.VALIDATION_ERROR, 403: ERROR_CODE.INVALID_TOKEN, 404: ERROR_CODE.ORDER_NOT_FOUND, 429: ERROR_CODE.RATE_LIMIT, 500: ERROR_CODE.BROKER_OFFLINE, 502: ERROR_CODE.BROKER_OFFLINE, 503: ERROR_CODE.BROKER_OFFLINE, 504: ERROR_CODE.TIMEOUT };

function extract(body) {
  if (!body || typeof body !== 'object') return { type: null, message: null };
  return { type: body.error_type || null, message: body.message || null };
}

function fromResponse(status, body, meta = {}) {
  const { type, message } = extract(body);
  let code = type ? TYPE_MAP[type] : null;
  if (!code && message) { const r = MESSAGE_RULES.find((x) => x.re.test(message)); if (r) code = r.code; }
  if (!code) code = STATUS_MAP[status] || (status >= 500 ? ERROR_CODE.BROKER_OFFLINE : ERROR_CODE.BROKER_REJECTED);
  const useMsg = message && message.length < 300 && !/^\s*<|html/i.test(message);
  return new BrokerError(code, useMsg ? message : null, {
    broker: BROKER,
    details: { brokerCode: type || null, brokerMessage: message || null, ...(meta.operation ? { operation: meta.operation } : {}) },
  });
}

module.exports = { fromResponse, extract };
