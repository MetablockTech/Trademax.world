/**
 * Motilal Oswal → normalized error translation.
 *
 * Motilal answers `{ status: 'ERROR', message, errorcode }` with an HTTP 200,
 * so the body is the only signal and the shared Indian message table does the
 * classification.
 */
const { makeErrorMapper } = require('../base/errorRules');

const extract = (body) => {
  if (!body || typeof body !== 'object') return { code: null, message: null };
  return { code: body.errorcode ? String(body.errorcode) : null, message: body.message || body.errormessage || null };
};

module.exports = makeErrorMapper({ broker: 'MOTILAL_OSWAL', extract });
