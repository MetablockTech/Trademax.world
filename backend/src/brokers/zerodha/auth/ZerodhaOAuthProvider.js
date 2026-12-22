/**
 * Zerodha (Kite Connect) OAUTH provider — powers "Login with Zerodha".
 *
 * Uses the PLATFORM's Kite Connect app credentials (env ZERODHA_API_KEY /
 * ZERODHA_API_SECRET) — NOT per-user. The user logs in on Kite's own page; Kite
 * redirects back with `request_token`, which we exchange (sha256 checksum →
 * /session/token) for the user's access_token + identity. The heavy lifting is
 * reused from KiteAuthProvider so the exchange logic lives in one place.
 */
const AuthProvider = require('../../base/AuthProvider');
const KiteAuthProvider = require('./KiteAuthProvider');
const { BrokerError, ERROR_CODE } = require('../../base/BrokerError');
const { AUTH_MODE } = require('../../constants');

const BROKER = 'ZERODHA';

class ZerodhaOAuthProvider extends AuthProvider {
  get mode() { return AUTH_MODE.OAUTH; }
  supportsRefresh() { return false; } // Kite access tokens are daily; user re-logs in.

  _appKey() {
    const k = (process.env.ZERODHA_API_KEY || '').trim();
    if (!k) throw new BrokerError(ERROR_CODE.UNSUPPORTED_OPERATION, 'Zerodha login is not configured (set ZERODHA_API_KEY / ZERODHA_API_SECRET).', { broker: BROKER });
    return k;
  }
  _appSecret() {
    const s = (process.env.ZERODHA_API_SECRET || '').trim();
    if (!s) throw new BrokerError(ERROR_CODE.UNSUPPORTED_OPERATION, 'Zerodha login is not configured (set ZERODHA_API_SECRET).', { broker: BROKER });
    return s;
  }

  /** Where to send the user to log in on Kite. `state` is our signed CSRF token. */
  async getAuthorizationUrl({ state } = {}) {
    const apiKey = this._appKey();
    let url = `https://kite.zerodha.com/connect/login?v=3&api_key=${encodeURIComponent(apiKey)}`;
    if (state) url += `&state=${encodeURIComponent(state)}`;
    return { url, state: state || null };
  }

  /** Kite redirects back with ?request_token=…&status=success → exchange it. */
  async handleCallback({ query = {}, requestToken } = {}) {
    const rt = String(requestToken || query.request_token || '').trim();
    if (String(query.status || 'success').toLowerCase() !== 'success' && !rt) {
      throw new BrokerError(ERROR_CODE.BROKER_UNAUTHORIZED, 'Zerodha login was cancelled or failed.', { broker: BROKER });
    }
    if (!rt) throw BrokerError.validation('Missing request_token from Kite.', null, BROKER);
    const apiKey = this._appKey();
    const apiSecret = this._appSecret();
    // Reuse the audited Kite exchange → { accessToken, apiKey, profile:{name,clientId} }.
    const kite = new KiteAuthProvider({ broker: BROKER, logger: this.logger });
    return kite.authenticate({ apiKey, apiSecret, requestToken: rt });
  }

  /** OAuth tokens are already exchanged/validated by handleCallback. */
  async authenticate(tokens = {}) {
    if (!tokens || !tokens.accessToken) throw new BrokerError(ERROR_CODE.INVALID_TOKEN, 'No Zerodha access token from OAuth.', { broker: BROKER });
    return tokens;
  }

  async validate(credentials = {}) {
    return new KiteAuthProvider({ broker: BROKER, logger: this.logger }).validate(credentials);
  }

  async revoke() { return { revoked: false, reason: 'Kite tokens expire daily.' }; }
}

module.exports = ZerodhaOAuthProvider;
