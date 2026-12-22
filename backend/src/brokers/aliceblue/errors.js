/**
 * Alice Blue → normalized error translation.
 *
 * Alice Blue reports failure in the body (`stat: 'Not_Ok'`, `emsg`) with an
 * HTTP 200, so classification is message-driven and the shared Indian rule
 * table does the work. A list response can also be an ARRAY whose first row
 * carries the error, which is what the extractor below handles.
 */
const { makeErrorMapper } = require('../base/errorRules');

const extract = (body) => {
  const row = Array.isArray(body) ? body[0] : body;
  if (!row || typeof row !== 'object') return { code: null, message: null };
  return { code: null, message: row.emsg || row.errorMessage || row.message || row.error || null };
};

module.exports = makeErrorMapper({ broker: 'ALICE_BLUE', extract });
