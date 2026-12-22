/**
 * Upstox authentication (MANUAL — token paste).
 *
 * Upstox issues a DAILY OAuth access token: it is minted from the login
 * redirect and dies the next morning at 03:30 IST regardless of use. Users
 * paste today's token here; the OAuth redirect flow lives in
 * UpstoxOAuthProvider and needs no change on this side.
 */
const AuthProvider = require('../../base/AuthProvider');
const UpstoxHttpClient = require('../UpstoxHttpClient');
const config = require('../config');
const { BrokerError, ERROR_CODE } = require('../../base/BrokerError');
const { AUTH_MODE } = require('../../constants');

const BROKER = 'UPSTOX';

/**
 * Upstox tokens expire daily at 03:30 IST (22:00 UTC the previous day).
 * Deriving it means the UI can prompt a reconnect before the first order of
 * the day fails, rather than after.
 */
function nextTokenExpiry(now = new Date()) {
  const expiry = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 22, 0, 0, 0));
  if (expiry <= now) expiry.setUTCDate(expiry.getUTCDate() + 1);
  return expiry;
}

class UpstoxAuthProvider extends AuthProvider {
  get mode() { return AUTH_MODE.MANUAL; }
  supportsRefresh() { return false; }

  credentialFields() {
    return [
      {
        key: 'accessToken',
        label: 'Access Token',
        type: 'password',
        required: true,
        help: 'Today\'s Upstox API access token. Generate it from your Upstox developer app — it expires daily at 03:30 IST.',
      },
    ];
  }

  async _profile(credentials) {
    const client = new UpstoxHttpClient({ credentials, logger: this.logger });
    const p = await client.request(config.ENDPOINTS.PROFILE, { operation: 'getProfile', category: 'nonTrading' });
    return p ? { name: p.user_name || p.user_id, clientId: p.user_id, email: p.email || null, exchanges: p.exchanges || [] } : null;
  }

  async authenticate(input = {}) {
    const accessToken = String(input.accessToken || '').trim();
    if (!accessToken) throw BrokerError.validation('An Upstox access token is required.', null, BROKER);

    let profile;
    try {
      profile = await this._profile({ accessToken });
    } catch (err) {
      const e = BrokerError.from(err, BROKER);
      if ([ERROR_CODE.INVALID_TOKEN, ERROR_CODE.TOKEN_EXPIRED, ERROR_CODE.BROKER_UNAUTHORIZED].includes(e.code)) {
        throw new BrokerError(ERROR_CODE.INVALID_TOKEN, 'That Upstox access token is invalid or has expired — Upstox tokens last one day.', { broker: BROKER });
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
      const profile = await this._profile(credentials);
      return { valid: true, expiresAt: nextTokenExpiry(), profile };
    } catch (err) {
      const e = BrokerError.from(err, BROKER);
      if ([ERROR_CODE.INVALID_TOKEN, ERROR_CODE.TOKEN_EXPIRED, ERROR_CODE.BROKER_UNAUTHORIZED].includes(e.code)) {
        return { valid: false, reason: e.message };
      }
      // A network blip is not proof the token is dead.
      throw e;
    }
  }
}

module.exports = UpstoxAuthProvider;
module.exports.nextTokenExpiry = nextTokenExpiry;
