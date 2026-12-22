/**
 * MODE 2 — OAuth / partner flow (plug point, deliberately not wired).
 *
 * Dhan's official partner programme issues tokens through a consent redirect
 * instead of a dashboard copy/paste. When we're onboarded as a partner, the
 * ONLY changes needed are:
 *
 *   1. Fill in the three methods below.
 *   2. Register this provider under AUTH_MODE.OAUTH in `dhan/index.js`.
 *
 * Nothing else moves. The frontend already calls
 *   GET  /api/broker/oauth/:broker/authorize
 *   GET  /api/broker/oauth/:broker/callback
 * which resolve the provider through the registry at runtime — so the same UI
 * that renders "paste your token" today renders "Login with Dhan" the moment
 * this class is registered.
 *
 * Until then every method throws UNSUPPORTED_OPERATION, which the routes
 * surface as a clean 501 rather than a half-working flow.
 */

const crypto = require('crypto');
const AuthProvider = require('../../base/AuthProvider');
const { BrokerError, ERROR_CODE } = require('../../base/BrokerError');
const { AUTH_MODE } = require('../../constants');

const BROKER = 'DHAN';

class DhanOAuthAuthProvider extends AuthProvider {
  get mode() { return AUTH_MODE.OAUTH; }

  /**
   * Partner tokens DO carry a refresh path — but we still report it from
   * config rather than assuming it, because the partner contract decides.
   */
  supportsRefresh() {
    return String(process.env.DHAN_OAUTH_REFRESH_ENABLED || 'false').toLowerCase() === 'true';
  }

  credentialFields() { return []; } // nothing to type — it's a redirect flow

  isConfigured() {
    return !!(process.env.DHAN_OAUTH_CLIENT_ID && process.env.DHAN_OAUTH_CLIENT_SECRET);
  }

  /** CSRF state — signed so the callback can verify it without server state. */
  static createState(userId) {
    const nonce = crypto.randomBytes(16).toString('hex');
    const payload = `${userId}.${Date.now()}.${nonce}`;
    const sig = crypto
      .createHmac('sha256', process.env.JWT_ACCESS_SECRET || 'broker-oauth-state')
      .update(payload)
      .digest('hex')
      .slice(0, 32);
    return `${Buffer.from(payload).toString('base64url')}.${sig}`;
  }

  static verifyState(state, userId) {
    try {
      const [b64, sig] = String(state).split('.');
      const payload = Buffer.from(b64, 'base64url').toString('utf8');
      const expected = crypto
        .createHmac('sha256', process.env.JWT_ACCESS_SECRET || 'broker-oauth-state')
        .update(payload)
        .digest('hex')
        .slice(0, 32);
      if (sig !== expected) return false;
      const [stateUser, ts] = payload.split('.');
      if (String(stateUser) !== String(userId)) return false;
      return Date.now() - Number(ts) < 10 * 60 * 1000; // 10 minute window
    } catch (_) { return false; }
  }

  // ── Partner consent flow ─────────────────────────────────────────────
  // Dhan's partner login is a consent redirect:
  //   1. generate-consent (partner-authed)      → consentId
  //   2. browser → <auth>/consent-login?consentId=…
  //   3. Dhan redirects back with ?tokenId=…     → consume-consent → accessToken
  // Endpoint paths/host are env-overridable so the partner contract can be
  // matched WITHOUT a code change — verify them against your Dhan partner docs.
  _base() { return String(process.env.DHAN_AUTH_BASE || 'https://auth.dhan.co').replace(/\/$/, ''); }

  _partner() {
    const id = (process.env.DHAN_OAUTH_CLIENT_ID || '').trim();
    const secret = (process.env.DHAN_OAUTH_CLIENT_SECRET || '').trim();
    if (!id || !secret) {
      throw new BrokerError(ERROR_CODE.UNSUPPORTED_OPERATION, 'Dhan partner login is not configured (set DHAN_OAUTH_CLIENT_ID / DHAN_OAUTH_CLIENT_SECRET).', { broker: BROKER });
    }
    return { id, secret };
  }

  // Partner-authenticated call to auth.dhan.co (partner_id / partner_secret headers).
  async _partnerFetch(path, { method = 'GET', query, timeoutMs = 8000 } = {}) {
    const { id, secret } = this._partner();
    let url = `${this._base()}${path}`;
    if (query && Object.keys(query).length) {
      const qs = new URLSearchParams(Object.entries(query).filter(([, v]) => v != null && v !== '').map(([k, v]) => [k, String(v)])).toString();
      if (qs) url += `?${qs}`;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res; let text = '';
    try {
      res = await fetch(url, { method, headers: { partner_id: id, partner_secret: secret, Accept: 'application/json' }, signal: controller.signal });
      text = await res.text();
    } catch (err) {
      clearTimeout(timer);
      throw controller.signal.aborted
        ? new BrokerError(ERROR_CODE.TIMEOUT, `Dhan partner API did not respond within ${timeoutMs}ms.`, { broker: BROKER })
        : BrokerError.from(err, BROKER);
    }
    clearTimeout(timer);
    let body = null;
    if (text) { try { body = JSON.parse(text); } catch (_) { body = { raw: text.slice(0, 300) }; } }
    if (!res.ok) {
      const msg = (body && (body.errorMessage || body.message || body.error)) || `Dhan partner API returned ${res.status}`;
      throw new BrokerError(res.status === 401 || res.status === 403 ? ERROR_CODE.INVALID_TOKEN : ERROR_CODE.BROKER_REJECTED, `Dhan: ${msg}`, { broker: BROKER });
    }
    return body || {};
  }

  /** Step 1+2: generate a consent, return the consent-login URL to redirect to. */
  async getAuthorizationUrl({ state } = {}) {
    this._partner();
    const genPath = process.env.DHAN_CONSENT_GENERATE_PATH || '/partner/generate-consent';
    const data = await this._partnerFetch(genPath, { method: 'GET' });
    const consentId = data.consentId || data.consentAppId || data.consent_id || data.consentID;
    if (!consentId) throw new BrokerError(ERROR_CODE.BROKER_REJECTED, 'Dhan did not return a consentId.', { broker: BROKER });
    const loginBase = process.env.DHAN_CONSENT_LOGIN_URL || `${this._base()}/consent-login`;
    let url = `${loginBase}?consentId=${encodeURIComponent(consentId)}`;
    if (state) url += `&state=${encodeURIComponent(state)}`;
    return { url, state: state || null };
  }

  /** Step 3: Dhan redirects back with a tokenId → consume it for the user token. */
  async handleCallback({ query = {} } = {}) {
    this._partner();
    const tokenId = String(query.tokenId || query.token_id || query.tokenID || '').trim();
    if (!tokenId) throw BrokerError.validation('Missing tokenId from the Dhan consent redirect.', null, BROKER);
    const consumePath = process.env.DHAN_CONSENT_CONSUME_PATH || '/partner/consume-consent';
    const data = await this._partnerFetch(consumePath, { method: 'GET', query: { tokenId } });
    const accessToken = data.accessToken || data.access_token;
    const dhanClientId = data.dhanClientId || data.clientId || data.dhan_client_id || data.dhanClientID;
    if (!accessToken) throw new BrokerError(ERROR_CODE.INVALID_TOKEN, 'Dhan did not return an access token from the consent.', { broker: BROKER });
    return {
      accessToken,
      apiKey: null,
      refreshToken: data.refreshToken || data.refresh_token || null,
      brokerClientId: dhanClientId || null,
      expiresAt: data.expiryTime ? new Date(data.expiryTime) : (data.expiresAt ? new Date(data.expiresAt) : null),
      scopes: ['trade'],
      profile: { name: data.dhanClientName || data.clientName || dhanClientId, clientId: dhanClientId, email: data.email || null },
    };
  }

  /** OAuth tokens are already exchanged/validated by handleCallback. */
  async authenticate(tokens = {}) {
    if (!tokens || !tokens.accessToken) throw new BrokerError(ERROR_CODE.INVALID_TOKEN, 'No Dhan access token from OAuth.', { broker: BROKER });
    return tokens;
  }

  async validate(credentials = {}) {
    // Both modes hit the same Dhan trading API — reuse the manual validator.
    try {
      const Manual = require('./DhanManualTokenAuthProvider');
      return await new Manual({ broker: BROKER, logger: this.logger }).validate(credentials);
    } catch (_) {
      return { valid: !!(credentials && credentials.accessToken) };
    }
  }
}

module.exports = DhanOAuthAuthProvider;
