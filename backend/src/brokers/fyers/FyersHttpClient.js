/**
 * FyersHttpClient — binds the shared RestClient to FYERS API v3.
 *
 * FYERS quirks: the auth header is `<appId>:<accessToken>` (no "Bearer"), and
 * every response carries `s: 'ok' | 'error'` — an HTTP 200 with `s:'error'` is
 * still a failure. The payload sits at the top level, not under `data`.
 */
const RestClient = require('../base/RestClient');
const errors = require('./errors');
const config = require('./config');

class FyersHttpClient extends RestClient {
  constructor(opts = {}) {
    super({
      ...opts,
      broker: 'FYERS',
      baseUrl: config.BASE_URL,
      errors,
      timeouts: config.TIMEOUTS,
      // apiKey holds the FYERS app id — see FyersAuthProvider.
      authHeaders: (creds) => ({ Authorization: `${creds.apiKey}:${creds.accessToken}` }),
      isSuccess: (body, res) => res.ok && (!body || body.s !== 'error'),
      // FYERS returns its payload inline (orderBook, netPositions, fund_limit…),
      // so the whole body is the result.
      unwrap: (body) => body,
    });
  }
}

module.exports = FyersHttpClient;
