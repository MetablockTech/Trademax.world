/**
 * 5paisa → normalized error translation.
 *
 * 5paisa nests everything under `body`, reports failure as a non-zero
 * `body.Status` with the reason in `body.Message`, and does it all under an
 * HTTP 200 — so the message table in base/errorRules does the classifying.
 */
const { makeErrorMapper } = require('../base/errorRules');

const extract = (body) => {
  const b = (body && body.body) || body;
  if (!b || typeof b !== 'object') return { code: null, message: null };
  return {
    code: b.Status != null ? String(b.Status) : null,
    message: b.Message || b.message || null,
  };
};

// Status codes are reused across unrelated failures (9 means "something was
// wrong with the request"), so none are pinned — the message decides.
module.exports = makeErrorMapper({ broker: 'FIVEPAISA', extract });
