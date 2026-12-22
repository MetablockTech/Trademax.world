/**
 * Noren → normalized error translation, shared by every Noren broker.
 *
 * Noren reports failure in the BODY, not the HTTP status: a rejected order, an
 * expired session and a bad symbol all arrive as HTTP 200 with
 * `{ stat: 'Not_Ok', emsg: '<reason>' }`. Classification is therefore entirely
 * message-driven, which is exactly what the shared Indian-broker rule table in
 * `base/errorRules.js` provides — so this file contributes only Noren's body
 * shape and adds no rules of its own.
 *
 * (Noren prefixes exchange rejections with "RED:". That is deliberately NOT
 * matched as a rule: the useful signal is the rest of the message, so
 * "RED: Order not found" classifies as ORDER_NOT_FOUND rather than being
 * flattened to a generic rejection. Anything genuinely unclassifiable still
 * falls through to BROKER_REJECTED.)
 *
 * `broker` is passed per-call via meta, since one mapper serves every Noren
 * broker: fromResponse(status, body, { broker, operation }).
 */
const { makeErrorMapper } = require('../base/errorRules');

/** Noren carries the reason in `emsg`; there is no machine-readable code. */
const extract = (body) => {
  if (!body || typeof body !== 'object') return { code: null, message: null };
  return { code: null, message: body.emsg || body.errmsg || body.message || body.error || null };
};

module.exports = makeErrorMapper({ extract });
