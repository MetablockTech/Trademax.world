/**
 * Upstox → normalized error translation.
 *
 * Upstox returns `{ status: 'error', errors: [{ errorCode, message }] }` with a
 * matching HTTP status, so the shared reader in `base/errorRules` already
 * understands the shape. Only the documented error codes worth pinning are
 * listed here — everything else falls through to the shared message table.
 */
const { makeErrorMapper } = require('../base/errorRules');
const { ERROR_CODE } = require('../base/BrokerError');

// Upstox UDAPI codes whose text is too generic to classify reliably.
const codeMap = {
  UDAPI100050: ERROR_CODE.INVALID_TOKEN,      // invalid/expired token
  UDAPI100073: ERROR_CODE.ORDER_NOT_FOUND,    // order not found
  UDAPI100038: ERROR_CODE.VALIDATION_ERROR,   // bad request payload
  UDAPI1108: ERROR_CODE.RATE_LIMIT,           // too many requests
  UDAPI100060: ERROR_CODE.MARGIN_ERROR,       // insufficient funds
};

module.exports = makeErrorMapper({ broker: 'UPSTOX', codeMap });
