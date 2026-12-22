/**
 * 5paisa authentication (MANUAL — user key + access token).
 *
 * 5paisa needs three values on a live call: the JWT access token (Authorization
 * header), the app user key (`head.key` in every request envelope) and the
 * client code (`ClientCode` in every body). They map onto `accessToken`,
 * `apiKey` and `brokerClientId` respectively.
 *
 * Access tokens are valid for the trading day.
 */
const AuthProvider = require('../../base/AuthProvider');
const FivePaisaHttpClient = require('../FivePaisaHttpClient');
const config = require('../config');
const { BrokerError, ERROR_CODE } = require('../../base/BrokerError');
const { AUTH_MODE } = require('../../constants');

const BROKER = 'FIVEPAISA';

/** 5paisa sessions die overnight; 06:00 IST is 00:30 UTC. */
function nextSessionExpiry(now = new Date()) {
  const expiry = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 30, 0, 0));
  if (expiry <= now) expiry.setUTCDate(expiry.getUTCDate() + 1);
  return expiry;
}

class FivePaisaAuthProvider extends AuthProvider {
  get mode() { return AUTH_MODE.MANUAL; }
  supportsRefresh() { return false; }

  credentialFields() {
    return [
      { key: 'clientCode', label: 'Client Code', type: 'text', required: true, help: 'Your 5paisa client code.' },
      { key: 'userKey', label: 'User Key (App Key)', type: 'password', required: true, help: 'The App User Key from your 5paisa API app.' },
      { key: 'accessToken', label: 'Access Token', type: 'password', required: true, help: 'The access token from the 5paisa login. It expires overnight.' },
    ];
  }

  /**
   * 5paisa has no profile endpoint, so the margin call doubles as the liveness
   * probe: cheap, always available, and it fails on a dead token.
   */
  async _probe(credentials) {
    const client = new FivePaisaHttpClient({ credentials, logger: this.logger });
    const d = await client.request(config.ENDPOINTS.FUNDS, {
      operation: 'validate',
      category: 'nonTrading',
      body: { ClientCode: credentials.brokerClientId },
    });
    return { name: null, clientId: credentials.brokerClientId, raw: !!d };
  }

  async authenticate(input = {}) {
    const clientCode = String(input.clientCode || '').trim().toUpperCase();
    const userKey = String(input.userKey || '').trim();
    const accessToken = String(input.accessToken || '').trim();

    const missing = [
      !clientCode && 'Client Code',
      !userKey && 'User Key',
      !accessToken && 'Access Token',
    ].filter(Boolean);
    if (missing.length) {
      throw BrokerError.validation(`5paisa needs every value to connect. Missing: ${missing.join(', ')}.`, null, BROKER);
    }

    const credentials = { accessToken, apiKey: userKey, brokerClientId: clientCode };
    let profile;
    try {
      profile = await this._probe(credentials);
    } catch (err) {
      const e = BrokerError.from(err, BROKER);
      if ([ERROR_CODE.INVALID_TOKEN, ERROR_CODE.TOKEN_EXPIRED, ERROR_CODE.BROKER_UNAUTHORIZED].includes(e.code)) {
        throw new BrokerError(
          ERROR_CODE.INVALID_TOKEN,
          '5paisa rejected that client code / user key / access token combination — access tokens expire daily.',
          { broker: BROKER }
        );
      }
      throw e;
    }

    return {
      accessToken,
      refreshToken: null,
      apiKey: userKey,
      brokerClientId: clientCode,
      expiresAt: nextSessionExpiry(),
      scopes: [],
      profile,
    };
  }

  async validate(credentials = {}) {
    try {
      const profile = await this._probe(credentials);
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

module.exports = FivePaisaAuthProvider;
module.exports.nextSessionExpiry = nextSessionExpiry;
