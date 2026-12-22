/**
 * ICICI Direct (Breeze) → normalized error translation.
 *
 * Breeze answers `{ Success, Status, Error }`. A failure carries a non-2xx
 * `Status` inside the body plus a human `Error` string, usually under an
 * HTTP 200, so the shared message table classifies it.
 */
const { makeErrorMapper } = require('../base/errorRules');

const extract = (body) => {
  if (!body || typeof body !== 'object') return { code: null, message: null };
  return {
    code: body.Status != null ? String(body.Status) : null,
    message: body.Error || body.error || body.Message || null,
  };
};

module.exports = makeErrorMapper({ broker: 'ICICI_DIRECT', extract });
