/**
 * IG Markets → normalized error translation. IG returns { errorCode: "error.x.y" }.
 */
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const BROKER = 'IG';

const RULES = [
  { re: /insufficient|margin|funds|balance/i, code: ERROR_CODE.MARGIN_ERROR },
  { re: /size|quantity|min-?deal|max-?size/i, code: ERROR_CODE.QUANTITY_ERROR },
  { re: /price|level|tolerance|min-?controlled-?risk/i, code: ERROR_CODE.PRICE_ERROR },
  { re: /market.*(closed|offline)|not-?open|outside.*hours/i, code: ERROR_CODE.MARKET_CLOSED },
  { re: /epic|instrument.*not|unknown.*market/i, code: ERROR_CODE.SYMBOL_NOT_FOUND },
  { re: /token|security|invalid.*session|client-?token|not-?logged-?in|invalid.*credential|invalid.*details/i, code: ERROR_CODE.INVALID_TOKEN },
  { re: /exceeded-?api-?key-?allowance|too-?many|rate/i, code: ERROR_CODE.RATE_LIMIT },
  { re: /deal.*not-?found|order.*not-?found/i, code: ERROR_CODE.ORDER_NOT_FOUND },
];
const STATUS_MAP = { 400: ERROR_CODE.VALIDATION_ERROR, 401: ERROR_CODE.INVALID_TOKEN, 403: ERROR_CODE.INVALID_TOKEN, 404: ERROR_CODE.ORDER_NOT_FOUND, 429: ERROR_CODE.RATE_LIMIT, 500: ERROR_CODE.BROKER_OFFLINE, 503: ERROR_CODE.BROKER_OFFLINE };

function fromResponse(status, body, meta = {}) {
  const errorCode = body && (body.errorCode || body.error) || null;
  let code = null;
  if (errorCode) { const r = RULES.find((x) => x.re.test(String(errorCode))); if (r) code = r.code; }
  if (!code) code = STATUS_MAP[status] || (status >= 500 ? ERROR_CODE.BROKER_OFFLINE : ERROR_CODE.BROKER_REJECTED);
  return new BrokerError(code, errorCode ? String(errorCode).replace(/^error\./, '').replace(/[.-]/g, ' ') : null, {
    broker: BROKER, details: { brokerCode: errorCode || null, brokerMessage: errorCode || null, ...(meta.operation ? { operation: meta.operation } : {}) },
  });
}

module.exports = { fromResponse };
