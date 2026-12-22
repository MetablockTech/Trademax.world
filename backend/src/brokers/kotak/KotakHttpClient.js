/**
 * KotakHttpClient — binds the shared RestClient to the Kotak Neo API.
 *
 * Neo needs three auth headers plus a fixed fin-key, and every call carries the
 * `sId` server-id query parameter. Both are applied here so no call site has to
 * remember them.
 */
const RestClient = require('../base/RestClient');
const errors = require('./errors');
const config = require('./config');
const session = require('./session');

class KotakHttpClient extends RestClient {
  constructor(opts = {}) {
    const sess = session.unpack(opts.credentials && opts.credentials.apiKey);
    super({
      ...opts,
      broker: 'KOTAK',
      baseUrl: config.BASE_URL,
      errors,
      timeouts: config.TIMEOUTS,
      authHeaders: (creds) => ({
        Authorization: `Bearer ${creds.accessToken}`,
        Sid: sess.sid || '',
        Auth: sess.viewToken || '',
        'neo-fin-key': config.FIN_KEY,
      }),
      isSuccess: (body, res) => {
        if (!res.ok) return false;
        if (!body) return true;
        // Neo reports business failures in the body under an HTTP 200.
        if (body.stat !== undefined) return body.stat === 'Ok';
        return !body.errMsg;
      },
      unwrap: (body) => body,
    });
    this.session = sess;
  }

  /** Every Neo endpoint wants the server id as `sId`. */
  request(endpoint, opts = {}) {
    return super.request(endpoint, {
      ...opts,
      query: { sId: this.session.serverId || '', ...(opts.query || {}) },
    });
  }
}

module.exports = KotakHttpClient;
