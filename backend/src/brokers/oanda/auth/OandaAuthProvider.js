/**
 * OANDA auth — a personal access token + account id.
 *
 * OANDA uses one long-lived API token (generated in "Manage API Access"). No
 * login/refresh dance. The token works against either the practice or the live
 * host, so the user picks the environment; we store it with the account id as
 * "<env>|<accountId>" in brokerClientId so the HTTP client targets the right
 * host. Auth stays isolated so it can be replaced later without touching orders.
 */
const AuthProvider = require('../../base/AuthProvider');
const OandaHttpClient = require('../OandaHttpClient');
const config = require('../config');
const { BrokerError, ERROR_CODE } = require('../../base/BrokerError');
const { AUTH_MODE } = require('../../constants');

const BROKER = 'OANDA';

class OandaAuthProvider extends AuthProvider {
  get mode() { return AUTH_MODE.MANUAL; }
  supportsRefresh() { return false; }

  credentialFields() {
    return [
      { key: 'accessToken', label: 'API Token', type: 'password', required: true, help: 'OANDA → Manage API Access → Generate.' },
      { key: 'accountId', label: 'Account ID', type: 'text', required: true, placeholder: '101-004-1234567-001' },
      { key: 'environment', label: 'Environment', type: 'text', required: false, placeholder: 'practice or live', help: 'Defaults to practice.' },
    ];
  }

  async authenticate(input = {}) {
    const token = String(input.accessToken || input.apiToken || '').trim();
    const accountId = String(input.accountId || '').trim();
    let environment = String(input.environment || '').trim().toLowerCase();
    if (!token) throw BrokerError.validation('OANDA API Token is required.', null, BROKER);
    if (!accountId) throw BrokerError.validation('OANDA Account ID is required.', null, BROKER);
    if (environment && !['practice', 'live'].includes(environment)) environment = '';

    // Auto-detect the environment if not given: try the stated one, else both.
    const candidates = environment ? [environment] : ['practice', 'live'];
    let summary = null; let usedEnv = null; let lastErr = null;
    for (const env of candidates) {
      try {
        const client = new OandaHttpClient({ credentials: { accessToken: token, brokerClientId: `${env}|${accountId}` }, logger: this.logger });
        const resp = await client.request(config.ENDPOINTS.SUMMARY, { operation: 'validate', category: 'nonTrading' });
        summary = resp && resp.account; usedEnv = env; break;
      } catch (err) { lastErr = BrokerError.from(err, BROKER); }
    }
    if (!summary || !usedEnv) {
      throw new BrokerError(ERROR_CODE.INVALID_TOKEN, `OANDA rejected the token/account (${lastErr ? lastErr.message : 'no valid environment'}).`, { broker: BROKER });
    }

    return {
      accessToken: token,
      apiKey: null,
      brokerClientId: `${usedEnv}|${accountId}`,   // env travels with the account id
      refreshToken: null,
      expiresAt: null,                              // OANDA tokens are long-lived
      scopes: [usedEnv],
      profile: { name: summary.alias || accountId, clientId: accountId },
    };
  }

  async validate(credentials = {}) {
    try {
      const client = new OandaHttpClient({ credentials, logger: this.logger });
      const resp = await client.request(config.ENDPOINTS.SUMMARY, { operation: 'validate', category: 'nonTrading' });
      return { valid: true, profile: resp && resp.account ? { name: resp.account.alias } : null };
    } catch (err) {
      const e = BrokerError.from(err, BROKER);
      if ([ERROR_CODE.INVALID_TOKEN, ERROR_CODE.TOKEN_EXPIRED, ERROR_CODE.BROKER_UNAUTHORIZED].includes(e.code)) return { valid: false, reason: e.message };
      throw e;
    }
  }

  async revoke() { return { revoked: false, reason: 'OANDA tokens are revoked from the OANDA dashboard.' }; }
}

module.exports = OandaAuthProvider;
