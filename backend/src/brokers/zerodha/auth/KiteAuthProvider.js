/**
 * Zerodha (Kite Connect) auth.
 *
 * Kite's access token is valid only for the trading day. Two ways to obtain it,
 * both supported here (the frontend renders whichever fields the user fills):
 *
 *   A) DIRECT — user pastes `apiKey` + `accessToken` (generated via their own
 *      Kite login / script). Simplest, mirrors Dhan's manual flow.
 *   B) EXCHANGE — user provides `apiKey` + `apiSecret` + `requestToken` (from
 *      the Kite login redirect). We compute the checksum and exchange it for an
 *      access token. We store ONLY the resulting access token + apiKey — never
 *      the api secret.
 *
 * Auth is isolated so the full 3-legged OAuth redirect can replace this later
 * without touching order execution.
 */
const crypto = require('crypto');
const AuthProvider = require('../../base/AuthProvider');
const KiteHttpClient = require('../KiteHttpClient');
const config = require('../config');
const { BrokerError, ERROR_CODE } = require('../../base/BrokerError');
const { AUTH_MODE } = require('../../constants');

const BROKER = 'ZERODHA';

class KiteAuthProvider extends AuthProvider {
  get mode() { return AUTH_MODE.MANUAL; }
  supportsRefresh() { return false; }

  credentialFields() {
    return [
      { key: 'apiKey', label: 'Kite API Key', type: 'text', required: true, help: 'From developers.kite.trade → your app.' },
      { key: 'accessToken', label: 'Access Token', type: 'password', required: false, help: 'Paste today\'s access token — OR fill API Secret + Request Token below to generate one.' },
      { key: 'apiSecret', label: 'API Secret', type: 'password', required: false, help: 'Only needed to generate an access token from a request token.' },
      { key: 'requestToken', label: 'Request Token', type: 'password', required: false, help: 'From the Kite login redirect (?request_token=…).' },
    ];
  }

  async authenticate(input = {}) {
    const apiKey = String(input.apiKey || '').trim();
    if (!apiKey) throw BrokerError.validation('Kite API Key is required.', null, BROKER);

    let accessToken = String(input.accessToken || '').trim();
    let profile = null;

    // Path B — exchange request_token for an access token.
    if (!accessToken) {
      const apiSecret = String(input.apiSecret || '').trim();
      const requestToken = String(input.requestToken || '').trim();
      if (!apiSecret || !requestToken) {
        throw BrokerError.validation('Provide an Access Token, or an API Secret + Request Token to generate one.', null, BROKER);
      }
      const checksum = crypto.createHash('sha256').update(apiKey + requestToken + apiSecret).digest('hex');
      const client = new KiteHttpClient({ credentials: { apiKey, accessToken: 'pending' }, logger: this.logger });
      let data;
      try {
        data = await client.request(config.ENDPOINTS.SESSION, {
          operation: 'session', category: 'nonTrading',
          form: { api_key: apiKey, request_token: requestToken, checksum },
        });
      } catch (err) { throw BrokerError.from(err, BROKER); }
      accessToken = data && data.access_token;
      if (!accessToken) throw new BrokerError(ERROR_CODE.INVALID_TOKEN, 'Kite did not return an access token — check the API secret and request token.', { broker: BROKER });
      profile = { name: data.user_name || data.user_id, clientId: data.user_id };
    }

    // Validate + fetch profile.
    if (!profile) {
      try {
        const authed = new KiteHttpClient({ credentials: { apiKey, accessToken }, logger: this.logger });
        const p = await authed.request(config.ENDPOINTS.PROFILE, { operation: 'getProfile', category: 'nonTrading' });
        profile = p ? { name: p.user_name || p.user_id, clientId: p.user_id } : null;
      } catch (err) {
        const e = BrokerError.from(err, BROKER);
        if ([ERROR_CODE.INVALID_TOKEN, ERROR_CODE.TOKEN_EXPIRED].includes(e.code)) {
          throw new BrokerError(ERROR_CODE.INVALID_TOKEN, 'That Kite access token is invalid or expired.', { broker: BROKER });
        }
        throw e;
      }
    }

    return {
      accessToken,
      apiKey,                          // stored (encrypted) — needed on every request
      brokerClientId: profile ? profile.clientId : null,
      refreshToken: null,
      // Kite tokens expire ~06:00 next day; treat as end-of-day.
      expiresAt: new Date(Date.now() + 12 * 60 * 60 * 1000),
      scopes: [],
      profile,
    };
  }

  async validate(credentials = {}) {
    try {
      const client = new KiteHttpClient({ credentials, logger: this.logger });
      const p = await client.request(config.ENDPOINTS.PROFILE, { operation: 'validate', category: 'nonTrading' });
      return { valid: true, profile: p ? { name: p.user_name } : null };
    } catch (err) {
      const e = BrokerError.from(err, BROKER);
      if ([ERROR_CODE.INVALID_TOKEN, ERROR_CODE.TOKEN_EXPIRED, ERROR_CODE.BROKER_UNAUTHORIZED].includes(e.code)) return { valid: false, reason: e.message };
      throw e;
    }
  }

  async revoke(credentials = {}) {
    try {
      const client = new KiteHttpClient({ credentials, logger: this.logger });
      await client.request(config.ENDPOINTS.INVALIDATE, { operation: 'invalidate', category: 'nonTrading', query: { api_key: credentials.apiKey, access_token: credentials.accessToken } });
      return { revoked: true };
    } catch (_) { return { revoked: false }; }
  }
}

module.exports = KiteAuthProvider;
