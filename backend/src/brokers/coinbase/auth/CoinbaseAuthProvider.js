/**
 * Coinbase auth — an HMAC API key the user creates in Coinbase (Settings → API,
 * with "Trade" permission). No login/refresh: the secret signs every request.
 * The API key name is stored in `apiKey`, the secret in `accessToken` (both
 * encrypted at rest); we validate by hitting the signed /accounts endpoint.
 */
const AuthProvider = require('../../base/AuthProvider');
const CoinbaseHttpClient = require('../CoinbaseHttpClient');
const config = require('../config');
const { BrokerError, ERROR_CODE } = require('../../base/BrokerError');
const { AUTH_MODE } = require('../../constants');

const BROKER = 'COINBASE';

class CoinbaseAuthProvider extends AuthProvider {
  get mode() { return AUTH_MODE.MANUAL; }
  supportsRefresh() { return false; }

  credentialFields() {
    return [
      { key: 'apiKey', label: 'API Key', type: 'password', required: true, help: 'Coinbase → Settings → API → New key, with the "Trade" permission.' },
      { key: 'apiSecret', label: 'API Secret', type: 'password', required: true, help: 'Shown only once when the key is created.' },
    ];
  }

  async authenticate(input = {}) {
    const apiKey = String(input.apiKey || '').trim();
    const apiSecret = String(input.apiSecret || input.secret || '').trim();
    if (!apiKey) throw BrokerError.validation('Coinbase API Key is required.', null, BROKER);
    if (!apiSecret) throw BrokerError.validation('Coinbase API Secret is required.', null, BROKER);

    try {
      const client = new CoinbaseHttpClient({ credentials: { apiKey, accessToken: apiSecret }, logger: this.logger });
      await client.request(config.ENDPOINTS.ACCOUNTS, { operation: 'validate', category: 'nonTrading', query: { limit: 1 } });
    } catch (err) {
      const e = BrokerError.from(err, BROKER);
      throw new BrokerError(ERROR_CODE.INVALID_TOKEN, `Coinbase rejected the key/secret (${e.message}).`, { broker: BROKER });
    }

    return {
      accessToken: apiSecret,
      apiKey,
      brokerClientId: null,
      refreshToken: null,
      expiresAt: null,
      scopes: ['trade'],
      profile: { name: 'Coinbase', clientId: null },
    };
  }

  async validate(credentials = {}) {
    try {
      const client = new CoinbaseHttpClient({ credentials, logger: this.logger });
      await client.request(config.ENDPOINTS.ACCOUNTS, { operation: 'validate', category: 'nonTrading', query: { limit: 1 } });
      return { valid: true, profile: { name: 'Coinbase' } };
    } catch (err) {
      const e = BrokerError.from(err, BROKER);
      if ([ERROR_CODE.INVALID_TOKEN, ERROR_CODE.TOKEN_EXPIRED, ERROR_CODE.BROKER_UNAUTHORIZED].includes(e.code)) return { valid: false, reason: e.message };
      throw e;
    }
  }

  async revoke() { return { revoked: false, reason: 'Delete the API key from your Coinbase account to revoke.' }; }
}

module.exports = CoinbaseAuthProvider;
