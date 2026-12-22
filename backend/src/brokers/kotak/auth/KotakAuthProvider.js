/**
 * Kotak Neo authentication (MANUAL — session paste).
 *
 * A Neo login yields four values that every subsequent call needs: the OAuth
 * access token, a session id, a view token and a server id. Users paste all
 * four; the access token goes in `accessToken`, the UCC in `brokerClientId`,
 * and the remaining three are packed into `apiKey` (see kotak/session.js for
 * why).
 *
 * Neo sessions are valid for the trading day.
 */
const AuthProvider = require('../../base/AuthProvider');
const KotakHttpClient = require('../KotakHttpClient');
const config = require('../config');
const session = require('../session');
const { BrokerError, ERROR_CODE } = require('../../base/BrokerError');
const { AUTH_MODE } = require('../../constants');

const BROKER = 'KOTAK';

/** Neo sessions die overnight; 06:00 IST is 00:30 UTC. */
function nextSessionExpiry(now = new Date()) {
  const expiry = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 30, 0, 0));
  if (expiry <= now) expiry.setUTCDate(expiry.getUTCDate() + 1);
  return expiry;
}

class KotakAuthProvider extends AuthProvider {
  get mode() { return AUTH_MODE.MANUAL; }
  supportsRefresh() { return false; }

  credentialFields() {
    return [
      { key: 'ucc', label: 'UCC / Client Code', type: 'text', required: true, help: 'Your Kotak Securities client code.' },
      { key: 'accessToken', label: 'Access Token', type: 'password', required: true, help: 'The OAuth access token from the Neo login response.' },
      { key: 'sid', label: 'Session ID (sid)', type: 'password', required: true, help: 'The `sid` value from the Neo login response.' },
      { key: 'viewToken', label: 'View Token', type: 'password', required: true, help: 'The `token` value from the Neo login response, sent as the Auth header.' },
      { key: 'serverId', label: 'Server ID (hsServerId)', type: 'text', required: true, help: 'The `hsServerId` from the Neo login response, sent as the sId query parameter.' },
    ];
  }

  /**
   * Neo has no lightweight profile endpoint, so the limits call doubles as the
   * liveness probe: it is cheap and fails on a dead session.
   */
  async _probe(credentials) {
    const client = new KotakHttpClient({ credentials, logger: this.logger });
    const d = await client.request(config.ENDPOINTS.FUNDS, { operation: 'validate', category: 'nonTrading' });
    return { name: null, clientId: credentials.brokerClientId, raw: !!d };
  }

  async authenticate(input = {}) {
    const ucc = String(input.ucc || '').trim().toUpperCase();
    const accessToken = String(input.accessToken || '').trim();
    const sid = String(input.sid || '').trim();
    const viewToken = String(input.viewToken || '').trim();
    const serverId = String(input.serverId || '').trim();

    const missing = [
      !ucc && 'UCC / Client Code',
      !accessToken && 'Access Token',
      !sid && 'Session ID',
      !viewToken && 'View Token',
      !serverId && 'Server ID',
    ].filter(Boolean);
    if (missing.length) {
      throw BrokerError.validation(`Kotak Neo needs every login value. Missing: ${missing.join(', ')}.`, null, BROKER);
    }

    const apiKey = session.pack({ sid, serverId, viewToken });
    let profile;
    try {
      profile = await this._probe({ accessToken, apiKey, brokerClientId: ucc });
    } catch (err) {
      const e = BrokerError.from(err, BROKER);
      if ([ERROR_CODE.INVALID_TOKEN, ERROR_CODE.TOKEN_EXPIRED, ERROR_CODE.BROKER_UNAUTHORIZED].includes(e.code)) {
        throw new BrokerError(
          ERROR_CODE.INVALID_TOKEN,
          'Kotak Neo rejected that session — Neo logins expire daily, so generate a fresh one and reconnect.',
          { broker: BROKER }
        );
      }
      throw e;
    }

    return {
      accessToken,
      refreshToken: null,
      apiKey,
      brokerClientId: ucc,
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

module.exports = KotakAuthProvider;
module.exports.nextSessionExpiry = nextSessionExpiry;
