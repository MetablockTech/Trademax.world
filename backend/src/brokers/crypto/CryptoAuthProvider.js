/**
 * MANUAL auth for every spec-driven spot exchange: the user creates an API key
 * in their own exchange account and pastes key + secret (+ passphrase where the
 * exchange issues one). There is no login or refresh — the secret signs every
 * request and is never sent.
 *
 * Storage matches the Binance adapter's convention so nothing downstream has to
 * special-case these brokers:
 *   apiKey         → the public API key
 *   accessToken    → the signing secret
 *   brokerClientId → the passphrase (only for KuCoin / Bitget)
 *
 * Validation calls the exchange's own balance endpoint, so a key that is real
 * but lacks trading permission still fails at connect time rather than on the
 * user's first order.
 */
const AuthProvider = require('../base/AuthProvider');
const CryptoHttpClient = require('./CryptoHttpClient');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');
const { AUTH_MODE } = require('../constants');

class CryptoAuthProvider extends AuthProvider {
  constructor(ctx = {}) {
    super({ ...ctx, broker: ctx.spec.code });
    this.spec = ctx.spec;
  }

  get mode() { return AUTH_MODE.MANUAL; }
  supportsRefresh() { return false; }

  credentialFields() {
    const { name } = this.spec;
    const fields = [
      {
        key: 'apiKey', label: 'API Key', type: 'password', required: true,
        help: `${name} → API Management → create a key with SPOT TRADING enabled.`,
      },
      {
        key: 'apiSecret', label: 'API Secret', type: 'password', required: true,
        help: 'Shown only once, when the key is created.',
      },
    ];
    if (this.spec.passphrase) {
      fields.push({
        key: 'passphrase', label: 'API Passphrase', type: 'password', required: true,
        help: `The passphrase you chose while creating the ${name} API key (not your login password).`,
      });
    }
    return fields;
  }

  async _probe(credentials) {
    const client = new CryptoHttpClient({ spec: this.spec, credentials, logger: this.logger });
    const { query, body } = this.spec.build.balances();
    return client.request(this.spec.endpoints.BALANCES, {
      query, body, operation: 'validate', category: 'nonTrading',
    });
  }

  async authenticate(input = {}) {
    const code = this.spec.code;
    const apiKey = String(input.apiKey || '').trim();
    const apiSecret = String(input.apiSecret || input.secret || '').trim();
    const passphrase = String(input.passphrase || '').trim();

    if (!apiKey) throw BrokerError.validation(`${this.spec.name} API Key is required.`, null, code);
    if (!apiSecret) throw BrokerError.validation(`${this.spec.name} API Secret is required.`, null, code);
    if (this.spec.passphrase && !passphrase) {
      throw BrokerError.validation(`${this.spec.name} API Passphrase is required.`, null, code);
    }

    const credentials = { apiKey, accessToken: apiSecret, brokerClientId: passphrase || null };
    try {
      await this._probe(credentials);
    } catch (err) {
      const e = BrokerError.from(err, code);
      // A network/venue failure is not the user's key being wrong — only
      // rewrite the ones that genuinely mean "these credentials are bad".
      if ([ERROR_CODE.INVALID_TOKEN, ERROR_CODE.BROKER_UNAUTHORIZED, ERROR_CODE.BROKER_REJECTED].includes(e.code)) {
        throw new BrokerError(ERROR_CODE.INVALID_TOKEN, `${this.spec.name} rejected these API credentials (${e.message}).`, { broker: code });
      }
      throw e;
    }

    return {
      accessToken: apiSecret,                 // the signing secret (encrypted at rest)
      apiKey,                                 // sent on every request
      brokerClientId: passphrase || null,     // the passphrase, where required
      refreshToken: null,
      expiresAt: null,                        // API keys don't expire — revoke at the exchange
      scopes: ['spot'],
      profile: { name: `${this.spec.name} Spot`, clientId: null },
    };
  }

  async validate(credentials = {}) {
    try {
      await this._probe(credentials);
      return { valid: true, profile: { name: `${this.spec.name} Spot` } };
    } catch (err) {
      const e = BrokerError.from(err, this.spec.code);
      if ([ERROR_CODE.INVALID_TOKEN, ERROR_CODE.TOKEN_EXPIRED, ERROR_CODE.BROKER_UNAUTHORIZED].includes(e.code)) {
        return { valid: false, reason: e.message };
      }
      throw e;
    }
  }

  async revoke() {
    return { revoked: false, reason: `Delete the API key in your ${this.spec.name} account to fully revoke access.` };
  }
}

module.exports = CryptoAuthProvider;
