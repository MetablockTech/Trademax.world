/**
 * Angel One (SmartAPI) auth — TOTP login.
 *
 * Unlike Dhan's pasted long-lived token, Angel issues a SESSION token
 * (jwtToken) via a login call that needs: API key + client code + PIN + a TOTP
 * (computed from the TOTP secret the user set when enabling SmartAPI). The
 * session is valid for the trading day → daily reconnect (like most login-based
 * brokers). We store the resulting jwtToken (+ apiKey for every request header)
 * and DO NOT persist the PIN/TOTP-secret.
 *
 * Auth stays isolated here so it can be swapped for the publisher/OAuth login
 * later without touching order execution.
 */
const { authenticator } = require('otplib');
const AuthProvider = require('../../base/AuthProvider');
const AngelHttpClient = require('../AngelHttpClient');
const config = require('../config');
const { BrokerError, ERROR_CODE } = require('../../base/BrokerError');
const { AUTH_MODE } = require('../../constants');

const BROKER = 'ANGEL_ONE';

class AngelAuthProvider extends AuthProvider {
  get mode() { return AUTH_MODE.MANUAL; }
  supportsRefresh() { return false; }

  credentialFields() {
    return [
      { key: 'apiKey', label: 'SmartAPI Key', type: 'password', required: true, help: 'From smartapi.angelone.in → My Apps.' },
      { key: 'clientCode', label: 'Client Code (Login ID)', type: 'text', required: true, placeholder: 'A12345' },
      { key: 'pin', label: 'PIN', type: 'password', required: true, help: 'Your Angel One login PIN.' },
      { key: 'totp', label: 'TOTP Secret', type: 'password', required: true, help: 'The base32 secret shown when you enabled TOTP (not the 6-digit code).' },
    ];
  }

  /** Compute a fresh 6-digit TOTP from the stored base32 secret. */
  _totp(secret) {
    const raw = String(secret || '').replace(/\s+/g, '');
    // If the user pasted a 6-digit code instead of the secret, use it as-is.
    if (/^\d{6}$/.test(raw)) return raw;
    try { return authenticator.generate(raw); }
    catch (_) { throw new BrokerError(ERROR_CODE.VALIDATION_ERROR, 'Invalid TOTP secret — paste the base32 secret from Angel One.', { broker: BROKER }); }
  }

  async authenticate(input = {}) {
    const apiKey = String(input.apiKey || '').trim();
    const clientCode = String(input.clientCode || input.clientcode || '').trim();
    const pin = String(input.pin || input.password || '').trim();
    if (!apiKey) throw BrokerError.validation('SmartAPI Key is required.', null, BROKER);
    if (!clientCode) throw BrokerError.validation('Client Code is required.', null, BROKER);
    if (!pin) throw BrokerError.validation('PIN is required.', null, BROKER);

    const totp = this._totp(input.totp || input.totpSecret);
    // Login via a client that only has the apiKey (no session yet).
    const client = new AngelHttpClient({ credentials: { accessToken: 'login', apiKey }, logger: this.logger });
    let data;
    try {
      data = await client.request(config.ENDPOINTS.LOGIN, {
        operation: 'login', category: 'nonTrading',
        body: { clientcode: clientCode, password: pin, totp },
      });
    } catch (err) {
      throw BrokerError.from(err, BROKER);
    }
    if (!data || !data.jwtToken) {
      throw new BrokerError(ERROR_CODE.INVALID_TOKEN, 'Angel One login failed — check API key, client code, PIN and TOTP.', { broker: BROKER });
    }

    // Fetch the profile for a display name (best-effort).
    let profile = null;
    try {
      const authed = new AngelHttpClient({ credentials: { accessToken: data.jwtToken, apiKey }, logger: this.logger });
      profile = await authed.request(config.ENDPOINTS.PROFILE, { operation: 'getProfile', category: 'nonTrading' });
    } catch (_) { /* non-fatal */ }

    return {
      accessToken: data.jwtToken,
      refreshToken: data.refreshToken || null,
      apiKey,                       // stored (encrypted) — needed on every request
      brokerClientId: clientCode,
      // SmartAPI sessions expire end of trading day; treat as ~a day.
      expiresAt: new Date(Date.now() + 12 * 60 * 60 * 1000),
      scopes: [],
      profile: profile ? { name: profile.name || profile.clientcode, clientId: profile.clientcode } : { name: clientCode },
    };
  }

  async validate(credentials = {}) {
    try {
      const client = new AngelHttpClient({ credentials, logger: this.logger });
      const profile = await client.request(config.ENDPOINTS.PROFILE, { operation: 'validate', category: 'nonTrading' });
      return { valid: true, profile: profile ? { name: profile.name || profile.clientcode } : null };
    } catch (err) {
      const e = BrokerError.from(err, BROKER);
      if ([ERROR_CODE.INVALID_TOKEN, ERROR_CODE.TOKEN_EXPIRED, ERROR_CODE.BROKER_UNAUTHORIZED].includes(e.code)) {
        return { valid: false, reason: e.message };
      }
      throw e;
    }
  }

  async revoke(credentials = {}) {
    try {
      const client = new AngelHttpClient({ credentials, logger: this.logger });
      await client.request(config.ENDPOINTS.LOGOUT, { operation: 'logout', category: 'nonTrading', body: { clientcode: credentials.brokerClientId } });
      return { revoked: true };
    } catch (_) { return { revoked: false, reason: 'logout failed' }; }
  }
}

module.exports = AngelAuthProvider;
