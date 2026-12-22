/**
 * algoRoomTokens — the two tokens that join this platform to Algorooms, and
 * the rule that says what an Algorooms token may touch here.
 *
 * Algorooms is the strategy engine; this platform is the broker. The user
 * never signs in to Algorooms: pressing "Algo" on the Trade page mints a short
 * SSO token, Algorooms exchanges it (server to server) for a long-lived ALGO
 * access token bound to ONE trading account, and from then on every order the
 * strategy places arrives through the ordinary trading API with that token.
 *
 *   SSO token    HS256 with ALGOROOM_SSO_SECRET (shared with Algorooms), 90 s,
 *                single use (its jti is burned on exchange). Carries who, which
 *                account, which symbol, and where this API lives (apiBase), so
 *                a white-label broker's user lands back on that broker's host.
 *
 *   ALGO token   an ordinary access token (JWT_ACCESS_SECRET) with
 *                scope: 'algo'. Long-lived, so middleware/auth checks the
 *                AlgoLink row it names on every request — revoking the link
 *                kills the token at once, and the token is confined to the
 *                trading, instruments, fx and algo routes (algoPathAllowed).
 *
 * Pure: no models, no network. tests/algoRoomSso.test.js drives it directly.
 */
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { signAccessToken } = require('./jwt');

const SSO_PURPOSE = 'algoroom-sso';
const SSO_TTL_SECONDS = 90;
const ALGO_SCOPE = 'algo';
const DEFAULT_LINK_DAYS = 30;

/** Routes an ALGO-scoped token may call. Everything else is 403. */
const ALGO_ALLOWED_PREFIXES = Object.freeze(['/api/trading', '/api/instruments', '/api/algo', '/api/fx']);

const ssoSecret = () => String(process.env.ALGOROOM_SSO_SECRET || '').trim();
const algoRoomUrl = () => String(process.env.ALGOROOM_URL || '').trim().replace(/\/+$/, '');
const linkDays = () => {
  const n = Number(process.env.ALGOROOM_LINK_DAYS);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 365) : DEFAULT_LINK_DAYS;
};

/** Both halves must be set before the Algo button appears anywhere. */
const isConfigured = () => Boolean(ssoSecret() && algoRoomUrl());

/**
 * Mints the SSO token the browser carries to Algorooms.
 * `claims`: { userId, tenantId, accountId, symbol, email, name, apiBase, wsUrl }.
 */
const signSsoToken = (claims, { secret = ssoSecret(), ttlSeconds = SSO_TTL_SECONDS } = {}) => {
  if (!secret) throw new Error('ALGOROOM_SSO_SECRET is not set');
  const jti = crypto.randomBytes(16).toString('hex');
  const payload = {
    purpose: SSO_PURPOSE,
    sub: String(claims.userId),
    tenantId: claims.tenantId ? String(claims.tenantId) : null,
    accountId: String(claims.accountId),
    symbol: claims.symbol ? String(claims.symbol).toUpperCase() : null,
    email: claims.email || '',
    name: claims.name || '',
    apiBase: claims.apiBase,
    wsUrl: claims.wsUrl || null,
    jti,
  };
  return { token: jwt.sign(payload, secret, { expiresIn: ttlSeconds }), jti, expiresIn: ttlSeconds };
};

/**
 * Verifies an SSO token. Throws an Error with `.code` so the controller can
 * map it: SSO_TOKEN_INVALID | SSO_TOKEN_EXPIRED | SSO_TOKEN_PURPOSE.
 */
const verifySsoToken = (token, { secret = ssoSecret() } = {}) => {
  if (!secret) {
    const err = new Error('ALGOROOM_SSO_SECRET is not set');
    err.code = 'SSO_NOT_CONFIGURED';
    throw err;
  }
  let payload;
  try {
    payload = jwt.verify(String(token || ''), secret);
  } catch (e) {
    const err = new Error(e && e.name === 'TokenExpiredError' ? 'SSO token expired' : 'SSO token invalid');
    err.code = e && e.name === 'TokenExpiredError' ? 'SSO_TOKEN_EXPIRED' : 'SSO_TOKEN_INVALID';
    throw err;
  }
  if (!payload || payload.purpose !== SSO_PURPOSE || !payload.sub || !payload.accountId || !payload.jti) {
    const err = new Error('Not an Algorooms SSO token');
    err.code = 'SSO_TOKEN_PURPOSE';
    throw err;
  }
  return payload;
};

/**
 * The long-lived token Algorooms keeps. Same secret as a login token so the
 * existing verifyAccessToken (REST and /ws) accepts it; `scope: 'algo'` is
 * what middleware/auth branches on.
 */
const signAlgoAccessToken = ({ userId, role, accountId, linkId, days = linkDays() }) => {
  const jti = crypto.randomBytes(16).toString('hex');
  const expiresAt = new Date(Date.now() + days * 86400 * 1000);
  const token = signAccessToken(
    { sub: String(userId), role, scope: ALGO_SCOPE, accountId: String(accountId), linkId: String(linkId), jti },
    { expiresIn: `${days}d` }
  );
  return { token, jti, expiresAt };
};

const isAlgoPayload = (payload) => Boolean(payload && payload.scope === ALGO_SCOPE);

/** `/api/trading/orders?x=1` → allowed; `/api/wallet/withdraw` → not. */
const algoPathAllowed = (url) => {
  const path = String(url || '').split('?')[0];
  return ALGO_ALLOWED_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`));
};

module.exports = {
  SSO_PURPOSE,
  SSO_TTL_SECONDS,
  ALGO_SCOPE,
  ALGO_ALLOWED_PREFIXES,
  isConfigured,
  algoRoomUrl,
  linkDays,
  signSsoToken,
  verifySsoToken,
  signAlgoAccessToken,
  isAlgoPayload,
  algoPathAllowed,
};
