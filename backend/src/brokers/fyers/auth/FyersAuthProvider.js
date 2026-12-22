/**
 * FYERS authentication (MANUAL — app id + token paste).
 *
 * FYERS signs every request with `<appId>:<accessToken>`, so BOTH values are
 * needed on each call. The connection record has an `apiKey` slot for exactly
 * this (Zerodha uses it the same way), so the app id lives there.
 *
 * FYERS access tokens are valid for the trading day and expire the next
 * morning.
 */
const AuthProvider = require('../../base/AuthProvider');
const FyersHttpClient = require('../FyersHttpClient');
const config = require('../config');
const { BrokerError, ERROR_CODE } = require('../../base/BrokerError');
const { AUTH_MODE } = require('../../constants');

const BROKER = 'FYERS';

/** FYERS tokens die at ~06:00 IST (00:30 UTC) the following day. */
function nextTokenExpiry(now = new Date()) {
  const expiry = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 30, 0, 0));
  if (expiry <= now) expiry.setUTCDate(expiry.getUTCDate() + 1);
  return expiry;
}

class FyersAuthProvider extends AuthProvider {
  get mode() { return AUTH_MODE.MANUAL; }
  supportsRefresh() { return false; }

  credentialFields() {
    return [
      { key: 'appId', label: 'App ID', type: 'text', required: true, placeholder: 'XXXXXXXXXX-100', help: 'From your FYERS API dashboard (myapi.fyers.in).' },
      { key: 'accessToken', label: 'Access Token', type: 'password', required: true, help: "Today's FYERS access token — it expires the next morning." },
    ];
  }

  async _profile(credentials) {
    const client = new FyersHttpClient({ credentials, logger: this.logger });
    const res = await client.request(config.ENDPOINTS.PROFILE, { operation: 'getProfile', category: 'nonTrading' });
    const d = (res && res.data) || {};
    return { name: d.name || d.display_name || null, clientId: d.fy_id || d.id || null, email: d.email_id || null };
  }

  async authenticate(input = {}) {
    const appId = String(input.appId || '').trim();
    const accessToken = String(input.accessToken || '').trim();
    if (!appId) throw BrokerError.validation('FYERS App ID is required.', null, BROKER);
    if (!accessToken) throw BrokerError.validation('A FYERS access token is required.', null, BROKER);

    let profile;
    try {
      profile = await this._profile({ appId, apiKey: appId, accessToken });
    } catch (err) {
      const e = BrokerError.from(err, BROKER);
      if ([ERROR_CODE.INVALID_TOKEN, ERROR_CODE.TOKEN_EXPIRED, ERROR_CODE.BROKER_UNAUTHORIZED].includes(e.code)) {
        throw new BrokerError(ERROR_CODE.INVALID_TOKEN, 'That FYERS App ID / access token pair was rejected — tokens expire daily.', { broker: BROKER });
      }
      throw e;
    }

    return {
      accessToken,
      refreshToken: null,
      // Stored (encrypted) — needed on every subsequent request.
      apiKey: appId,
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
      throw e;
    }
  }
}

module.exports = FyersAuthProvider;
module.exports.nextTokenExpiry = nextTokenExpiry;
