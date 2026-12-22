/**
 * FivePaisaHttpClient — binds the shared RestClient to the 5paisa OpenAPI.
 *
 * 5paisa wraps every request as `{ head: { key }, body: {...} }` and every
 * response as `{ head, body }` with the real status inside `body.Status`
 * (0 = success). Both wrappers are handled here so the adapter deals only in
 * plain payloads.
 */
const RestClient = require('../base/RestClient');
const errors = require('./errors');
const config = require('./config');

class FivePaisaHttpClient extends RestClient {
  constructor(opts = {}) {
    super({
      ...opts,
      broker: 'FIVEPAISA',
      baseUrl: config.BASE_URL,
      errors,
      timeouts: config.TIMEOUTS,
      authHeaders: (creds) => ({ Authorization: `Bearer ${creds.accessToken}` }),
      isSuccess: (body, res) => {
        if (!res.ok) return false;
        const b = (body && body.body) || body;
        // Status 0 is success; anything else (or a missing body) is a failure.
        return !!b && (b.Status === 0 || b.Status === '0');
      },
      unwrap: (body) => (body && body.body !== undefined ? body.body : body),
    });
  }

  /** Wrap the caller payload in the 5paisa envelope. */
  request(endpoint, opts = {}) {
    if (opts.body === undefined) return super.request(endpoint, opts);
    return super.request(endpoint, {
      ...opts,
      // `key` is the 5paisa user key, stored in the apiKey slot.
      body: { head: { key: this.credentials.apiKey || '' }, body: opts.body },
    });
  }
}

module.exports = FivePaisaHttpClient;
