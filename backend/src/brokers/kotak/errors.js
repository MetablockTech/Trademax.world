/**
 * Kotak Neo → normalized error translation.
 *
 * Neo answers `{ stat: 'Not_Ok', errMsg }` or `{ stCode, errMsg }`, sometimes
 * under HTTP 200. The shared Indian message table handles the wording.
 */
const { makeErrorMapper } = require('../base/errorRules');

const extract = (body) => {
  if (!body || typeof body !== 'object') return { code: null, message: null };
  const row = Array.isArray(body.data) ? body.data[0] : body;
  return {
    code: body.stCode ? String(body.stCode) : null,
    message: row.errMsg || row.emsg || body.errMsg || body.message || body.error || null,
  };
};

module.exports = makeErrorMapper({ broker: 'KOTAK', extract });
