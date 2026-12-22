/**
 * Alice Blue authentication (MANUAL — user id + session id).
 *
 * The ANT API signs every request with `Bearer <userId> <sessionId>`, so both
 * halves are needed on every call: the user id goes in `brokerClientId` and the
 * session id in `accessToken`. Session ids are issued per trading day.
 */
const AuthProvider = require('../../base/AuthProvider');
const AliceBlueHttpClient = require('../AliceBlueHttpClient');
const config = require('../config');
const { BrokerError, ERROR_CODE } = require('../../base/BrokerError');
const { AUTH_MODE } = require('../../constants');

const BROKER = 'ALICE_BLUE';

/** Alice Blue sessions die overnight; 06:00 IST is 00:30 UTC. */
function nextSessionExpiry(now = new Date()) {
  const expiry = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 30, 0, 0));
  if (expiry <= now) expiry.setUTCDate(expiry.getUTCDate() + 1);
  return expiry;
}

class AliceBlueAuthProvider extends AuthProvider {
  get mode() { return AUTH_MODE.MANUAL; }
  supportsRefresh() { return false; }

  credentialFields() {
    return [
      { key: 'userId', label: 'User ID', type: 'text', required: true, help: 'Your Alice Blue client ID.' },
      {
        key: 'sessionId',
        label: 'Session ID',
        type: 'password',
        required: true,
        help: 'The ANT API session id for today, from the Alice Blue API dashboard. It expires overnight.',
      },
    ];
  }

  async _profile(credentials) {
    const client = new AliceBlueHttpClient({ credentials, logger: this.logger });
    // ANT reads are POSTs, and this one takes an empty body.
    const d = await client.request(config.ENDPOINTS.PROFILE, {
      operation: 'accountDetails', category: 'nonTrading', body: {},
    });
    const row = Array.isArray(d) ? d[0] : d;
    if (!row) return null;
    return {
      name: row.accountName || row.accountId || null,
      clientId: row.accountId || credentials.brokerClientId,
      email: row.emailAddr || null,
    };
  }

  async authenticate(input = {}) {
    const userId = String(input.userId || '').trim().toUpperCase();
    const sessionId = String(input.sessionId || '').trim();
    if (!userId) throw BrokerError.validation('Alice Blue User ID is required.', null, BROKER);
    if (!sessionId) throw BrokerError.validation('An Alice Blue session id is required.', null, BROKER);

    let profile;
    try {
      profile = await this._profile({ brokerClientId: userId, accessToken: sessionId });
    } catch (err) {
      const e = BrokerError.from(err, BROKER);
      if ([ERROR_CODE.INVALID_TOKEN, ERROR_CODE.TOKEN_EXPIRED, ERROR_CODE.BROKER_UNAUTHORIZED].includes(e.code)) {
        throw new BrokerError(
          ERROR_CODE.INVALID_TOKEN,
          'That Alice Blue user id / session id pair was rejected — ANT sessions expire daily.',
          { broker: BROKER }
        );
      }
      throw e;
    }

    return {
      accessToken: sessionId,
      refreshToken: null,
      brokerClientId: userId,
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
      // A network blip is not proof the session is dead.
      throw e;
    }
  }
}

module.exports = AliceBlueAuthProvider;
module.exports.nextSessionExpiry = nextSessionExpiry;
