/**
 * /api/algo — the Algorooms link. See services/algoRoom.service.
 */
const { sendSuccess, asyncHandler, AppError } = require('../utils/errors');
const algoRoom = require('../services/algoRoom.service');

const status = asyncHandler(async (req, res) => {
  sendSuccess(res, await algoRoom.status());
});

/** The Algo button: ?symbol=XAUUSD&accountId=… → { url } to open. */
const sso = asyncHandler(async (req, res) => {
  if (req.algo) throw new AppError('An Algorooms token cannot start another sign-in.', 403, 'ALGO_SCOPE');
  const { symbol, accountId } = req.query;
  sendSuccess(res, await algoRoom.createSsoUrl({ req, user: req.user, accountId, symbol }));
});

/** Server-to-server from Algorooms. Public route; the token is the credential. */
const exchange = asyncHandler(async (req, res) => {
  const token = req.body && req.body.token;
  if (!token || typeof token !== 'string') throw new AppError('token required', 400, 'TOKEN_REQUIRED');
  sendSuccess(res, await algoRoom.exchange({ token, ip: req.ip }));
});

const me = asyncHandler(async (req, res) => {
  sendSuccess(res, await algoRoom.describeLink(req));
});

/** ?symbol=RELIANCE  or  ?underlying=NIFTY&strike=25000&optionType=CE&expiry=2026-10-28 */
const resolve = asyncHandler(async (req, res) => {
  const found = await algoRoom.resolveInstrument(req.query || {});
  if (!found) throw new AppError('No matching instrument on this platform', 404, 'INSTRUMENT_NOT_FOUND');
  sendSuccess(res, found);
});

const links = asyncHandler(async (req, res) => {
  sendSuccess(res, await algoRoom.listLinks(req.userId));
});

const revoke = asyncHandler(async (req, res) => {
  sendSuccess(res, await algoRoom.revokeLink(req.userId, req.params.id));
});

module.exports = { status, sso, exchange, me, resolve, links, revoke };
