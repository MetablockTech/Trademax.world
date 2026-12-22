/**
 * GrowwHttpClient — binds the shared RestClient to the Groww API.
 *
 * Groww is a conventional bearer-token JSON API that wraps every response in
 * `{ status, payload }` and uses real HTTP status codes, so only the envelope
 * needs unwrapping.
 */
const RestClient = require('../base/RestClient');
const errors = require('./errors');
const config = require('./config');

class GrowwHttpClient extends RestClient {
  constructor(opts = {}) {
    super({
      ...opts,
      broker: 'GROWW',
      baseUrl: config.BASE_URL,
      errors,
      timeouts: config.TIMEOUTS,
      authHeaders: (creds) => ({
        Authorization: `Bearer ${creds.accessToken}`,
        'X-API-VERSION': '1.0',
      }),
      isSuccess: (body, res) => res.ok && (!body || body.status !== 'FAILURE'),
      unwrap: (body) => (body && body.payload !== undefined ? body.payload : body),
    });
  }
}

module.exports = GrowwHttpClient;
