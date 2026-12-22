/**
 * Angel One (SmartAPI) OAUTH provider — powers "Login with Angel One".
 *
 * Uses the PLATFORM's SmartAPI publisher app key (env ANGEL_PUBLISHER_API_KEY).
 * The user logs in on Angel's own publisher-login page (client code + PIN +
 * TOTP — we never see them); Angel redirects back with `auth_token`,
 * `refresh_token` and `feed_token` in the query. We validate the auth_token via
 * getProfile and store it. Unlike Zerodha, Angel issues a refresh_token, so the
 * session can be refreshed without a daily re-login.
 */
const AuthProvider = require('../../base/AuthProvider');
const AngelHttpClient = require('../AngelHttpClient');
const config = require('../config');
const { BrokerError, ERROR_CODE } = require('../../base/BrokerError');
const { AUTH_MODE } = require('../../constants');

const BROKER = 'ANGEL_ONE';

class AngelOAuthProvider extends AuthProvider {
  get mode() { return AUTH_MODE.OAUTH; }
  supportsRefresh() { return true; }

  _appKey() {
    const k = (process.env.ANGEL_PUBLISHER_API_KEY || process.env.SMARTAPI_PUBLISHER_KEY || '').trim();
    if (!k) throw new BrokerError(ERROR_CODE.UNSUPPORTED_OPERATION, 'Angel One login is not configured (set ANGEL_PUBLISHER_API_KEY).', { broker: BROKER });
    return k;
  }

  async getAuthorizationUrl() {
    // NOTE: `state` is deliberately NOT forwarded to Angel (see below) — the
    // controller passes it, but we ignore it.
    const apiKey = this._appKey();
    // Angel's publisher login rejects the request with "Invalid redirect url"
    // whenever a `state` query param is present — a known SmartAPI bug (forum
    // topic 5424, "Issue with customer state in redirect uri"). So we DELIBERATELY
    // omit state here — and Angel never echoes one back, so no caller can rely
    // on `state` to match Angel's redirect to the request that started it.
    const url = `https://smartapi.angelone.in/publisher-login?api_key=${encodeURIComponent(apiKey)}`;
    return { url, state: null };
  }

  /** Angel redirects back with ?auth_token=…&feed_token=…&refresh_token=… */
  async handleCallback({ query = {} } = {}) {
    const apiKey = this._appKey();
    const authToken = String(query.auth_token || query.authToken || query.jwtToken || '').trim();
    const refreshToken = String(query.refresh_token || query.refreshToken || '').trim() || null;
    const feedToken = String(query.feed_token || query.feedToken || '').trim() || null;
    if (!authToken) throw new BrokerError(ERROR_CODE.BROKER_UNAUTHORIZED, 'Angel login did not return a token (cancelled or failed).', { broker: BROKER });

    // Validate the token + read identity.
    let profile = { name: null, clientId: null, email: null };
    try {
      const client = new AngelHttpClient({ credentials: { accessToken: authToken, apiKey }, logger: this.logger });
      const p = await client.request(config.ENDPOINTS.PROFILE, { operation: 'getProfile', category: 'nonTrading' });
      const d = (p && (p.data || p)) || {};
      profile = { name: d.name || d.clientcode || null, clientId: d.clientcode || null, email: d.email || null };
    } catch (err) {
      throw new BrokerError(ERROR_CODE.INVALID_TOKEN, 'Angel rejected the login token.', { broker: BROKER });
    }

    return {
      accessToken: authToken,
      apiKey,
      refreshToken,
      brokerClientId: profile.clientId,
      feedToken,
      expiresAt: null,
      scopes: ['trade'],
      profile,
    };
  }

  async authenticate(tokens = {}) {
    if (!tokens || !tokens.accessToken) throw new BrokerError(ERROR_CODE.INVALID_TOKEN, 'No Angel token from OAuth.', { broker: BROKER });
    return tokens;
  }

  async validate(credentials = {}) {
    try {
      const client = new AngelHttpClient({ credentials, logger: this.logger });
      await client.request(config.ENDPOINTS.PROFILE, { operation: 'validate', category: 'nonTrading' });
      return { valid: true };
    } catch (err) {
      const e = BrokerError.from(err, BROKER);
      if ([ERROR_CODE.INVALID_TOKEN, ERROR_CODE.TOKEN_EXPIRED, ERROR_CODE.BROKER_UNAUTHORIZED].includes(e.code)) return { valid: false, reason: e.message };
      throw e;
    }
  }

  async revoke() { return { revoked: false, reason: 'Angel sessions expire; refresh or re-login.' }; }
}

module.exports = AngelOAuthProvider;
