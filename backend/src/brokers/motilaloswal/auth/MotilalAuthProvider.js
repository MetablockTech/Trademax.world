/**
 * Motilal Oswal authentication (MANUAL — API key + auth token).
 *
 * Motilal signs every request with BOTH an `ApiKey` header and an
 * `Authorization` token, so both are stored: the API key in `apiKey` and the
 * auth token in `accessToken`. The client code rides in `brokerClientId`
 * because it is also required as `vendorinfo` on every call and as
 * `clientcode` in every order body.
 *
 * Tokens are issued per trading day.
 */
const AuthProvider = require('../../base/AuthProvider');
const MotilalHttpClient = require('../MotilalHttpClient');
const config = require('../config');
const { BrokerError, ERROR_CODE } = require('../../base/BrokerError');
const { AUTH_MODE } = require('../../constants');

const BROKER = 'MOTILAL_OSWAL';

/** Motilal sessions die overnight; 06:00 IST is 00:30 UTC. */
function nextSessionExpiry(now = new Date()) {
  const expiry = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 30, 0, 0));
  if (expiry <= now) expiry.setUTCDate(expiry.getUTCDate() + 1);
  return expiry;
}

class MotilalAuthProvider extends AuthProvider {
  get mode() { return AUTH_MODE.MANUAL; }
  supportsRefresh() { return false; }

  credentialFields() {
    return [
      { key: 'clientCode', label: 'Client Code', type: 'text', required: true, help: 'Your Motilal Oswal client code.' },
      { key: 'apiKey', label: 'API Key', type: 'password', required: true, help: 'From your Motilal Oswal OpenAPI app.' },
      { key: 'authToken', label: 'Auth Token', type: 'password', required: true, help: 'The auth token issued at login. It expires overnight.' },
    ];
  }

  async _profile(credentials) {
    const client = new MotilalHttpClient({ credentials, logger: this.logger });
    const res = await client.request(config.ENDPOINTS.PROFILE, {
      operation: 'getProfile',
      category: 'nonTrading',
      body: { clientcode: credentials.brokerClientId },
    });
    const d = (res && res.data) || {};
    return {
      name: d.name || d.clientname || null,
      clientId: d.clientcode || credentials.brokerClientId,
      email: d.emailid || null,
    };
  }

  async authenticate(input = {}) {
    const clientCode = String(input.clientCode || '').trim().toUpperCase();
    const apiKey = String(input.apiKey || '').trim();
    const authToken = String(input.authToken || '').trim();
    if (!clientCode) throw BrokerError.validation('Motilal Oswal Client Code is required.', null, BROKER);
    if (!apiKey) throw BrokerError.validation('Motilal Oswal API Key is required.', null, BROKER);
    if (!authToken) throw BrokerError.validation('A Motilal Oswal auth token is required.', null, BROKER);

    const credentials = { accessToken: authToken, apiKey, brokerClientId: clientCode };
    let profile;
    try {
      profile = await this._profile(credentials);
    } catch (err) {
      const e = BrokerError.from(err, BROKER);
      if ([ERROR_CODE.INVALID_TOKEN, ERROR_CODE.TOKEN_EXPIRED, ERROR_CODE.BROKER_UNAUTHORIZED].includes(e.code)) {
        throw new BrokerError(
          ERROR_CODE.INVALID_TOKEN,
          'Motilal Oswal rejected that client code / API key / auth token combination — auth tokens expire daily.',
          { broker: BROKER }
        );
      }
      throw e;
    }

    return {
      accessToken: authToken,
      refreshToken: null,
      apiKey,
      brokerClientId: clientCode,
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

module.exports = MotilalAuthProvider;
module.exports.nextSessionExpiry = nextSessionExpiry;
