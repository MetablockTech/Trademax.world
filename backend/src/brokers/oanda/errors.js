/**
 * OANDA → normalized error translation.
 */
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');

const BROKER = 'OANDA';

const MESSAGE_RULES = [
  { re: /insufficient|margin|funds|balance|closeout/i, code: ERROR_CODE.MARGIN_ERROR },
  { re: /units|quantity|size|invalid.*amount/i, code: ERROR_CODE.QUANTITY_ERROR },
  { re: /price|bounds|tick|precision/i, code: ERROR_CODE.PRICE_ERROR },
  { re: /market.*(halted|closed)|trading.*halt|not.*tradeable/i, code: ERROR_CODE.MARKET_CLOSED },
  { re: /instrument.*not|unknown instrument|invalid instrument/i, code: ERROR_CODE.SYMBOL_NOT_FOUND },
  { re: /token|unauthor|insufficient authorization|invalid.*credential/i, code: ERROR_CODE.INVALID_TOKEN },
  { re: /rate limit|too many|throttl/i, code: ERROR_CODE.RATE_LIMIT },
  { re: /order.*(not exist|doesn't exist|not found)|no such order/i, code: ERROR_CODE.ORDER_NOT_FOUND },
];

const STATUS_MAP = { 400: ERROR_CODE.VALIDATION_ERROR, 401: ERROR_CODE.INVALID_TOKEN, 403: ERROR_CODE.BROKER_UNAUTHORIZED, 404: ERROR_CODE.ORDER_NOT_FOUND, 405: ERROR_CODE.UNSUPPORTED_OPERATION, 429: ERROR_CODE.RATE_LIMIT, 500: ERROR_CODE.BROKER_OFFLINE, 502: ERROR_CODE.BROKER_OFFLINE, 503: ERROR_CODE.BROKER_OFFLINE, 504: ERROR_CODE.TIMEOUT };

function extract(body) {
  if (!body || typeof body !== 'object') return { code: null, message: null };
  // OANDA returns errorCode/errorMessage, or an orderRejectTransaction with a reason.
  const reject = body.orderRejectTransaction || body.orderCancelRejectTransaction;
  return {
    code: body.errorCode || (reject && reject.reason) || null,
    message: body.errorMessage || (reject && (reject.rejectReason || reject.reason)) || null,
  };
}

function fromResponse(status, body, meta = {}) {
  const { code: brokerCode, message } = extract(body);
  let code = null;
  if (message) { const r = MESSAGE_RULES.find((x) => x.re.test(message)); if (r) code = r.code; }
  if (!code && brokerCode) { const r = MESSAGE_RULES.find((x) => x.re.test(String(brokerCode))); if (r) code = r.code; }
  if (!code) code = STATUS_MAP[status] || (status >= 500 ? ERROR_CODE.BROKER_OFFLINE : ERROR_CODE.BROKER_REJECTED);
  const useMsg = message && message.length < 300 && !/^\s*<|html/i.test(message);
  return new BrokerError(code, useMsg ? message : null, {
    broker: BROKER,
    details: { brokerCode: brokerCode || null, brokerMessage: message || null, ...(meta.operation ? { operation: meta.operation } : {}) },
  });
}

module.exports = { fromResponse, extract };
