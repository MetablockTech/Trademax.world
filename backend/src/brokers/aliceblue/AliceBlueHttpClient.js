/**
 * AliceBlueHttpClient — binds the shared RestClient to the ANT API v2.
 *
 * Alice Blue authenticates with a SPACE-separated pair in one header —
 * `Bearer <userId> <sessionId>` — and reports failure in the body with
 * `stat: 'Not_Ok'` under an HTTP 200. The payload is the body itself.
 */
const RestClient = require('../base/RestClient');
const errors = require('./errors');
const config = require('./config');

class AliceBlueHttpClient extends RestClient {
  constructor(opts = {}) {
    super({
      ...opts,
      broker: 'ALICE_BLUE',
      baseUrl: config.BASE_URL,
      errors,
      timeouts: config.TIMEOUTS,
      // brokerClientId holds the Alice Blue user id; accessToken the session id.
      authHeaders: (creds) => ({ Authorization: `Bearer ${creds.brokerClientId} ${creds.accessToken}` }),
      isSuccess: (body, res) => {
        if (!res.ok) return false;
        const row = Array.isArray(body) ? body[0] : body;
        // Only treat `stat` as authoritative when the broker actually sent it:
        // several read endpoints answer with a bare payload and no `stat`.
        return !row || row.stat === undefined || row.stat === 'Ok';
      },
      unwrap: (body) => body,
    });
  }
}

module.exports = AliceBlueHttpClient;
