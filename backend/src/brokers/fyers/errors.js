/**
 * FYERS → normalized error translation.
 *
 * FYERS answers `{ s: 'error', code: -<n>, message: '...' }` — usually with an
 * HTTP 200, so the body is the only signal. The shared Indian message table
 * does most of the work; the numeric codes pinned here are the ones whose text
 * is too generic to classify on its own.
 */
const { makeErrorMapper } = require('../base/errorRules');
const { ERROR_CODE } = require('../base/BrokerError');

const extract = (body) => {
  if (!body || typeof body !== 'object') return { code: null, message: null };
  return { code: body.code != null ? String(body.code) : null, message: body.message || body.s || null };
};

/**
 * Only codes with ONE unambiguous meaning belong here, because a code match
 * short-circuits the message table. FYERS' catch-all order-failure codes
 * (-99, -300) are deliberately absent: they are returned for margin, price and
 * quantity rejections alike, so their message is the informative part and
 * pinning them would flatten every rejection into a generic one.
 */
const codeMap = {
  '-15': ERROR_CODE.INVALID_TOKEN,   // could not authenticate
  '-16': ERROR_CODE.INVALID_TOKEN,   // token not found
  '-17': ERROR_CODE.INVALID_TOKEN,   // app id mismatch
  '-50': ERROR_CODE.ORDER_NOT_FOUND, // invalid order id
  '-352': ERROR_CODE.RATE_LIMIT,
};

module.exports = makeErrorMapper({ broker: 'FYERS', extract, codeMap });
