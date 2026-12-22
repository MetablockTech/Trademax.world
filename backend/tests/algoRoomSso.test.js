/**
 * Algorooms link — the token contract.
 *
 * Run:  node tests/algoRoomSso.test.js
 *
 * No network, no database. Drives utils/algoRoomTokens directly: the SSO
 * token the Trade page mints, the ALGO access token Algorooms is handed in
 * exchange, and the route allow-list that confines that token.
 *
 * What must hold:
 *   • an SSO token verifies only with the shared secret, only while fresh,
 *     and only when it says it is an SSO token (purpose) — a login token
 *     signed with the same secret is refused;
 *   • the ALGO token verifies as an ordinary access token (so /ws and the
 *     REST middleware accept it) and carries scope/accountId/linkId/jti;
 *   • the allow-list admits the trading, instruments, fx and algo routes
 *     and refuses wallet, auth and admin — including prefix look-alikes.
 */
const assert = require('assert');
const jwt = require('jsonwebtoken');

process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test-access-secret';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-secret';
process.env.ALGOROOM_SSO_SECRET = 'shared-sso-secret-for-tests';
process.env.ALGOROOM_URL = 'https://algo.example.com/';

const tokens = require('../src/utils/algoRoomTokens');
const { verifyAccessToken } = require('../src/utils/jwt');

let passed = 0;
const test = (name, fn) => {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
};

const claims = {
  userId: '64b000000000000000000001',
  tenantId: null,
  accountId: '64b000000000000000000002',
  symbol: 'nifty',
  email: 'trader@example.com',
  name: 'Trader One',
  apiBase: 'https://trading.example.com',
  wsUrl: 'wss://trading.example.com/ws',
};

console.log('algoRoomTokens');

test('isConfigured needs both the URL and the secret; the URL loses its trailing slash', () => {
  assert.strictEqual(tokens.isConfigured(), true);
  assert.strictEqual(tokens.algoRoomUrl(), 'https://algo.example.com');
  const saved = process.env.ALGOROOM_URL;
  process.env.ALGOROOM_URL = '';
  assert.strictEqual(tokens.isConfigured(), false);
  process.env.ALGOROOM_URL = saved;
});

test('an SSO token round-trips its claims, upper-cases the symbol and carries a jti', () => {
  const { token, jti, expiresIn } = tokens.signSsoToken(claims);
  assert.strictEqual(expiresIn, tokens.SSO_TTL_SECONDS);
  const payload = tokens.verifySsoToken(token);
  assert.strictEqual(payload.purpose, tokens.SSO_PURPOSE);
  assert.strictEqual(payload.sub, claims.userId);
  assert.strictEqual(payload.accountId, claims.accountId);
  assert.strictEqual(payload.symbol, 'NIFTY');
  assert.strictEqual(payload.apiBase, claims.apiBase);
  assert.strictEqual(payload.jti, jti);
  assert.ok(payload.exp - payload.iat <= tokens.SSO_TTL_SECONDS);
});

test('an SSO token signed with another secret is refused', () => {
  const { token } = tokens.signSsoToken(claims, { secret: 'someone-elses-secret' });
  assert.throws(() => tokens.verifySsoToken(token), (e) => e.code === 'SSO_TOKEN_INVALID');
});

test('an expired SSO token is refused with its own code', () => {
  const { token } = tokens.signSsoToken(claims, { ttlSeconds: -5 });
  assert.throws(() => tokens.verifySsoToken(token), (e) => e.code === 'SSO_TOKEN_EXPIRED');
});

test('a login-shaped token signed with the SSO secret is not an SSO token', () => {
  const lookalike = jwt.sign({ sub: claims.userId, role: 'USER' }, process.env.ALGOROOM_SSO_SECRET, { expiresIn: 60 });
  assert.throws(() => tokens.verifySsoToken(lookalike), (e) => e.code === 'SSO_TOKEN_PURPOSE');
});

test('without a secret configured, verification fails closed', () => {
  const saved = process.env.ALGOROOM_SSO_SECRET;
  process.env.ALGOROOM_SSO_SECRET = '';
  assert.throws(() => tokens.verifySsoToken('anything'), (e) => e.code === 'SSO_NOT_CONFIGURED');
  assert.throws(() => tokens.signSsoToken(claims));
  process.env.ALGOROOM_SSO_SECRET = saved;
});

test('the ALGO token is an ordinary access token carrying scope, account, link and jti', () => {
  const linkId = '64b000000000000000000003';
  const { token, jti, expiresAt } = tokens.signAlgoAccessToken({ userId: claims.userId, role: 'USER', accountId: claims.accountId, linkId, days: 30 });
  const payload = verifyAccessToken(token);
  assert.strictEqual(payload.sub, claims.userId);
  assert.strictEqual(payload.role, 'USER');
  assert.strictEqual(payload.scope, tokens.ALGO_SCOPE);
  assert.strictEqual(payload.accountId, claims.accountId);
  assert.strictEqual(payload.linkId, linkId);
  assert.strictEqual(payload.jti, jti);
  assert.ok(tokens.isAlgoPayload(payload));
  assert.ok(!tokens.isAlgoPayload({ sub: claims.userId, role: 'USER' }));
  // 30 days, give or take the second the test took.
  const days = (expiresAt.getTime() - Date.now()) / 86400000;
  assert.ok(days > 29.9 && days <= 30, `expected ~30 days, got ${days}`);
  assert.ok(Math.abs(payload.exp * 1000 - expiresAt.getTime()) < 2000);
});

test('the link lifetime is read from the environment and capped at a year', () => {
  const saved = process.env.ALGOROOM_LINK_DAYS;
  delete process.env.ALGOROOM_LINK_DAYS;
  assert.strictEqual(tokens.linkDays(), 30);
  process.env.ALGOROOM_LINK_DAYS = '7';
  assert.strictEqual(tokens.linkDays(), 7);
  process.env.ALGOROOM_LINK_DAYS = '9999';
  assert.strictEqual(tokens.linkDays(), 365);
  process.env.ALGOROOM_LINK_DAYS = 'nope';
  assert.strictEqual(tokens.linkDays(), 30);
  if (saved === undefined) delete process.env.ALGOROOM_LINK_DAYS; else process.env.ALGOROOM_LINK_DAYS = saved;
});

test('the allow-list admits trading, instruments, fx and algo and nothing else', () => {
  const ok = [
    '/api/trading/orders',
    '/api/trading/orders?accountId=1',
    '/api/trading/positions/abc/close',
    '/api/instruments/NIFTY',
    '/api/instruments',
    '/api/fx/rates',
    '/api/algo/me',
    '/api/algo/resolve?symbol=RELIANCE',
  ];
  const refused = [
    '/api/wallet/withdraw',
    '/api/auth/refresh',
    '/api/auth/me',
    '/api/admin/users',
    '/api/user/me',
    '/api/tradingx/orders',       // prefix look-alike
    '/api/instrumentsX',
    '/api/copy-trading/boxes',
    '/api/orders',                // the broker-module order endpoint
    '/api/broker/accounts',
    '',
  ];
  for (const p of ok) assert.strictEqual(tokens.algoPathAllowed(p), true, `should allow ${p}`);
  for (const p of refused) assert.strictEqual(tokens.algoPathAllowed(p), false, `should refuse ${p}`);
});

console.log(`\n${passed} passed`);
