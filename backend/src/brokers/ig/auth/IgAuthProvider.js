/**
 * IG Markets auth — session login.
 *
 * POST /session (with the API key + username + password) returns two session
 * tokens in RESPONSE HEADERS: CST and X-SECURITY-TOKEN. Those are what
 * authenticate every later call, so we capture and store them (CST →
 * accessToken, X-SECURITY-TOKEN → refreshToken) plus the API key. Sessions
 * expire after a few hours → periodic reconnect. We never store the password.
 */
const AuthProvider = require('../../base/AuthProvider');
const IgHttpClient = require('../IgHttpClient');
const config = require('../config');
const { BrokerError, ERROR_CODE } = require('../../base/BrokerError');
const { AUTH_MODE } = require('../../constants');

const BROKER = 'IG';

class IgAuthProvider extends AuthProvider {
  get mode() { return AUTH_MODE.MANUAL; }
  supportsRefresh() { return false; }

  credentialFields() {
    return [
      { key: 'apiKey', label: 'IG API Key', type: 'password', required: true, help: 'My IG → Settings → API keys.' },
      { key: 'identifier', label: 'Username', type: 'text', required: true },
      { key: 'password', label: 'Password', type: 'password', required: true },
      { key: 'environment', label: 'Environment', type: 'text', required: false, placeholder: 'demo or live', help: 'Defaults to demo.' },
    ];
  }

  async authenticate(input = {}) {
    const apiKey = String(input.apiKey || '').trim();
    const identifier = String(input.identifier || input.username || '').trim();
    const password = String(input.password || '').trim();
    let environment = String(input.environment || '').trim().toLowerCase();
    if (!apiKey) throw BrokerError.validation('IG API Key is required.', null, BROKER);
    if (!identifier) throw BrokerError.validation('Username is required.', null, BROKER);
    if (!password) throw BrokerError.validation('Password is required.', null, BROKER);
    if (environment && !['demo', 'live'].includes(environment)) environment = '';

    const candidates = environment ? [environment] : ['demo', 'live'];
    let out = null; let usedEnv = null; let lastErr = null;
    for (const env of candidates) {
      try {
        const client = new IgHttpClient({ credentials: { apiKey, brokerClientId: `${env}|` }, logger: this.logger });
        const { data, headers } = await client.request(config.ENDPOINTS.SESSION, { session: true, operation: 'login', category: 'nonTrading', body: { identifier, password } });
        const cst = headers.get('CST') || headers.get('cst');
        const xst = headers.get('X-SECURITY-TOKEN') || headers.get('x-security-token');
        if (!cst || !xst) { lastErr = new BrokerError(ERROR_CODE.INVALID_TOKEN, 'IG did not return session tokens.', { broker: BROKER }); continue; }
        out = { cst, xst, accountId: data && (data.currentAccountId || data.accountId), name: data && data.clientId };
        usedEnv = env; break;
      } catch (err) { lastErr = BrokerError.from(err, BROKER); }
    }
    if (!out) throw new BrokerError(ERROR_CODE.INVALID_TOKEN, `IG login failed (${lastErr ? lastErr.message : 'invalid details'}).`, { broker: BROKER });

    return {
      accessToken: out.cst,           // CST
      refreshToken: out.xst,          // X-SECURITY-TOKEN
      apiKey,
      brokerClientId: `${usedEnv}|${out.accountId || ''}`,
      expiresAt: new Date(Date.now() + 5 * 60 * 60 * 1000), // IG sessions ~6h
      scopes: [usedEnv],
      profile: { name: out.name || out.accountId, clientId: out.accountId },
    };
  }

  async validate(credentials = {}) {
    try {
      const client = new IgHttpClient({ credentials, logger: this.logger });
      await client.request(config.ENDPOINTS.ACCOUNTS, { operation: 'validate', category: 'nonTrading' });
      return { valid: true };
    } catch (err) {
      const e = BrokerError.from(err, BROKER);
      if ([ERROR_CODE.INVALID_TOKEN, ERROR_CODE.TOKEN_EXPIRED, ERROR_CODE.BROKER_UNAUTHORIZED].includes(e.code)) return { valid: false, reason: e.message };
      throw e;
    }
  }

  async revoke(credentials = {}) {
    try { const client = new IgHttpClient({ credentials, logger: this.logger }); await client.request({ method: 'DELETE', path: '/session', version: '1' }, { operation: 'logout', category: 'nonTrading' }); return { revoked: true }; }
    catch (_) { return { revoked: false }; }
  }
}

module.exports = IgAuthProvider;
