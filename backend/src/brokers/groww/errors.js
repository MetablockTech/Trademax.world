/**
 * Groww → normalized error translation.
 *
 * Groww answers `{ status: 'FAILURE', error: { code, message } }` and uses
 * conventional HTTP statuses, so the shared reader needs only a nudge to look
 * inside `error`.
 */
const { makeErrorMapper } = require('../base/errorRules');
const { ERROR_CODE } = require('../base/BrokerError');

const extract = (body) => {
  if (!body || typeof body !== 'object') return { code: null, message: null };
  const e = body.error || body;
  return { code: e.code || e.errorCode || null, message: e.message || body.message || null };
};

const codeMap = {
  GA000: ERROR_CODE.INVALID_TOKEN,   // authentication failure
  GA001: ERROR_CODE.BROKER_UNAUTHORIZED,
  GA002: ERROR_CODE.RATE_LIMIT,
};

module.exports = makeErrorMapper({ broker: 'GROWW', extract, codeMap });
