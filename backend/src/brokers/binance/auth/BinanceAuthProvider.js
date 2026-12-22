/**
 * Binance auth — an API key + secret the user creates in their Binance account
 * (Account → API Management, with "Enable Spot Trading"). No login/refresh: the
 * secret HMAC-signs every request. We store the API key in `apiKey` and the
 * secret in `accessToken` (both encrypted at rest), then validate by hitting
 * the signed /account endpoint.
 */
const AuthProvider = require('../../base/AuthProvider');
const BinanceHttpClient = require('../BinanceHttpClient');
const config = require('../config');
const { BrokerError, ERROR_CODE } = require('../../base/BrokerError');
const { AUTH_MODE } = require('../../constants');

const BROKER = 'BINANCE';

class BinanceAuthProvider extends AuthProvider {
  get mode() { return AUTH_MODE.MANUAL; }
  supportsRefresh() { return false; }

  credentialFields() {
    return [
      { key: 'apiKey', label: 'API Key', type: 'password', required: true, help: 'Binance → Account → API Management → Create API. Enable "Spot Trading".' },
      { key: 'apiSecret', label: 'API Secret', type: 'password', required: true, help: 'Shown only once when the key is created.' },
    ];
  }

  async authenticate(input = {}) {
    const apiKey = String(input.apiKey || '').trim();
    const apiSecret = String(input.apiSecret || input.secret || '').trim();
    if (!apiKey) throw BrokerError.validation('Binance API Key is required.', null, BROKER);
    if (!apiSecret) throw BrokerError.validation('Binance API Secret is required.', null, BROKER);

    let account;
    try {
      const client = new BinanceHttpClient({ credentials: { apiKey, accessToken: apiSecret }, logger: this.logger });
      account = await client.request(config.ENDPOINTS.ACCOUNT, { operation: 'validate', category: 'nonTrading' });
    } catch (err) {
      const e = BrokerError.from(err, BROKER);
      throw new BrokerError(ERROR_CODE.INVALID_TOKEN, `Binance rejected the key/secret (${e.message}).`, { broker: BROKER });
    }
    if (account && account.canTrade === false) {
      throw new BrokerError(ERROR_CODE.BROKER_UNAUTHORIZED, 'This Binance API key cannot trade — enable Spot Trading on it.', { broker: BROKER });
    }
    return {
      accessToken: apiSecret,   // the HMAC secret (encrypted at rest)
      apiKey,                   // the API key (encrypted at rest, sent in header)
      brokerClientId: null,
      refreshToken: null,
      expiresAt: null,          // API keys don't expire (revoke from Binance)
      scopes: ['spot'],
      profile: { name: 'Binance Spot', clientId: null },
    };
  }

  async validate(credentials = {}) {
    try {
      const client = new BinanceHttpClient({ credentials, logger: this.logger });
      await client.request(config.ENDPOINTS.ACCOUNT, { operation: 'validate', category: 'nonTrading' });
      return { valid: true, profile: { name: 'Binance Spot' } };
    } catch (err) {
      const e = BrokerError.from(err, BROKER);
      if ([ERROR_CODE.INVALID_TOKEN, ERROR_CODE.TOKEN_EXPIRED, ERROR_CODE.BROKER_UNAUTHORIZED].includes(e.code)) return { valid: false, reason: e.message };
      throw e;
    }
  }

  async revoke() { return { revoked: false, reason: 'Delete the API key from your Binance account to revoke.' }; }
}

module.exports = BinanceAuthProvider;
