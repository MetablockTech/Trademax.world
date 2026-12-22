/**
 * ICICI Direct (Breeze) authentication (MANUAL — app credentials + session).
 *
 * Breeze signs every call with the SECRET KEY, so unlike the token-only brokers
 * the secret has to be stored, not just used once. It lives in the
 * `refreshToken` slot (unused by Breeze, which has no refresh grant), the app
 * key in `apiKey`, and the daily session token in `accessToken`.
 *
 * Session tokens are generated from the Breeze login redirect and last one day.
 */
const AuthProvider = require('../../base/AuthProvider');
const BreezeHttpClient = require('../BreezeHttpClient');
const config = require('../config');
const { BrokerError, ERROR_CODE } = require('../../base/BrokerError');
const { AUTH_MODE } = require('../../constants');

const BROKER = 'ICICI_DIRECT';

/** Breeze sessions die overnight; 06:00 IST is 00:30 UTC. */
function nextSessionExpiry(now = new Date()) {
  const expiry = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 30, 0, 0));
  if (expiry <= now) expiry.setUTCDate(expiry.getUTCDate() + 1);
  return expiry;
}

class BreezeAuthProvider extends AuthProvider {
  get mode() { return AUTH_MODE.MANUAL; }
  supportsRefresh() { return false; }

  credentialFields() {
    return [
      { key: 'appKey', label: 'App Key', type: 'password', required: true, help: 'From your ICICI Direct Breeze API app.' },
      { key: 'secretKey', label: 'Secret Key', type: 'password', required: true, help: 'From the same Breeze app. Used to sign every request.' },
      { key: 'sessionToken', label: 'Session Token', type: 'password', required: true, help: 'The API session token from the Breeze login redirect. It expires overnight.' },
    ];
  }

  async _profile(credentials) {
    const client = new BreezeHttpClient({ credentials, logger: this.logger });
    const d = await client.request(config.ENDPOINTS.PROFILE, {
      operation: 'customerDetails',
      category: 'nonTrading',
      // Breeze wants the session token echoed in the body of this one call.
      body: { SessionToken: credentials.accessToken, AppKey: credentials.apiKey },
    });
    if (!d) return null;
    return {
      name: d.idirect_user_name || d.idirect_userid || null,
      clientId: d.idirect_userid || null,
      email: d.email_id || null,
      exchanges: d.exchange_status || null,
    };
  }

  async authenticate(input = {}) {
    const appKey = String(input.appKey || '').trim();
    const secretKey = String(input.secretKey || '').trim();
    const sessionToken = String(input.sessionToken || '').trim();

    const missing = [
      !appKey && 'App Key',
      !secretKey && 'Secret Key',
      !sessionToken && 'Session Token',
    ].filter(Boolean);
    if (missing.length) {
      throw BrokerError.validation(`ICICI Direct needs every Breeze value. Missing: ${missing.join(', ')}.`, null, BROKER);
    }

    const credentials = { accessToken: sessionToken, apiKey: appKey, refreshToken: secretKey };
    let profile;
    try {
      profile = await this._profile(credentials);
    } catch (err) {
      const e = BrokerError.from(err, BROKER);
      if ([ERROR_CODE.INVALID_TOKEN, ERROR_CODE.TOKEN_EXPIRED, ERROR_CODE.BROKER_UNAUTHORIZED].includes(e.code)) {
        throw new BrokerError(
          ERROR_CODE.INVALID_TOKEN,
          'ICICI Direct rejected that app key / secret / session token combination — Breeze session tokens expire daily.',
          { broker: BROKER }
        );
      }
      throw e;
    }

    return {
      accessToken: sessionToken,
      // The secret must persist: every future request is signed with it.
      refreshToken: secretKey,
      apiKey: appKey,
      brokerClientId: profile ? profile.clientId : null,
      expiresAt: nextSessionExpiry(),
      scopes: [],
      profile,
    };
  }

  async validate(credentials = {}) {
    try {
      const profile = await this._profile(credentials);
      return { valid: true, expiresAt: nextSessionExpiry(), profile };
    } catch (err) {
      const e = BrokerError.from(err, BROKER);
      if ([ERROR_CODE.INVALID_TOKEN, ERROR_CODE.TOKEN_EXPIRED, ERROR_CODE.BROKER_UNAUTHORIZED].includes(e.code)) {
        return { valid: false, reason: e.message };
      }
      throw e;
    }
  }
}

module.exports = BreezeAuthProvider;
module.exports.nextSessionExpiry = nextSessionExpiry;
