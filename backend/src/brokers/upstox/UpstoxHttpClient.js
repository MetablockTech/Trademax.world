/**
 * UpstoxHttpClient — a thin binding of the shared RestClient to Upstox v2.
 *
 * Upstox is a plain bearer-token JSON API, so the only broker-specific parts
 * are the auth header and the `{ status: 'success' | 'error' }` envelope it
 * wraps every response in.
 */
const RestClient = require('../base/RestClient');
const errors = require('./errors');
const config = require('./config');

class UpstoxHttpClient extends RestClient {
  constructor(opts = {}) {
    super({
      ...opts,
      broker: 'UPSTOX',
      baseUrl: config.BASE_URL,
      errors,
      timeouts: config.TIMEOUTS,
      authHeaders: (creds) => ({ Authorization: `Bearer ${creds.accessToken}` }),
      // Upstox signals failure in the envelope as well as the HTTP status; a
      // 200 carrying `status:'error'` is still a failure.
      isSuccess: (body, res) => res.ok && (!body || body.status !== 'error'),
    });
  }
}

module.exports = UpstoxHttpClient;
