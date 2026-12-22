/**
 * Groww authentication (MANUAL — token paste).
 *
 * Groww issues an API access token from its trading-API dashboard. Tokens are
 * daily, matching the other Indian brokers, so the same reconnect prompt
 * applies.
 */
const AuthProvider = require('../../base/AuthProvider');
const GrowwHttpClient = require('../GrowwHttpClient');
const config = require('../config');
const { BrokerError, ERROR_CODE } = require('../../base/BrokerError');
const { AUTH_MODE } = require('../../constants');

const BROKER = 'GROWW';

/** Groww tokens expire overnight; 06:00 IST is 00:30 UTC. */
function nextTokenExpiry(now = new Date()) {
  const expiry = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 30, 0, 0));
  if (expiry <= now) expiry.setUTCDate(expiry.getUTCDate() + 1);
  return expiry;
}

class GrowwAuthProvider extends AuthProvider {
  get mode() { return AUTH_MODE.MANUAL; }
  supportsRefresh() { return false; }

  credentialFields() {
    return [
      {
        key: 'accessToken',
        label: 'Access Token',
        type: 'password',
        required: true,
        help: 'Your Groww trading-API access token, generated in the Groww API dashboard.',
      },
    ];
  }

  /**
   * Groww exposes no profile endpoint, so the margins call doubles as the
   * liveness probe: it is cheap, always available, and fails with 401 on a
   * dead token.
   */
  async _probe(credentials) {
    const client = new GrowwHttpClient({ credentials, logger: this.logger });
    const d = await client.request(config.ENDPOINTS.FUNDS, { operation: 'validate', category: 'nonTrading' });
    return d ? { name: null, clientId: d.user_id || null } : null;
  }

  async authenticate(input = {}) {
    const accessToken = String(input.accessToken || '').trim();
    if (!accessToken) throw BrokerError.validation('A Groww access token is required.', null, BROKER);

    let profile;
    try {
      profile = await this._probe({ accessToken });
    } catch (err) {
      const e = BrokerError.from(err, BROKER);
      if ([ERROR_CODE.INVALID_TOKEN, ERROR_CODE.TOKEN_EXPIRED, ERROR_CODE.BROKER_UNAUTHORIZED].includes(e.code)) {
        throw new BrokerError(ERROR_CODE.INVALID_TOKEN, 'That Groww access token was rejected or has expired.', { broker: BROKER });
      }
      throw e;
    }

    return {
      accessToken,
      refreshToken: null,
      brokerClientId: profile ? profile.clientId : null,
      expiresAt: nextTokenExpiry(),
      scopes: [],
      profile,
    };
  }

  async validate(credentials = {}) {
    try {
      const profile = await this._probe(credentials);
      return { valid: true, expiresAt: nextTokenExpiry(), profile };
    } catch (err) {
      const e = BrokerError.from(err, BROKER);
      if ([ERROR_CODE.INVALID_TOKEN, ERROR_CODE.TOKEN_EXPIRED, ERROR_CODE.BROKER_UNAUTHORIZED].includes(e.code)) {
        return { valid: false, reason: e.message };
      }
      throw e;
    }
  }
}

module.exports = GrowwAuthProvider;
module.exports.nextTokenExpiry = nextTokenExpiry;
