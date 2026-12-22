/**
 * BreezeHttpClient — binds the shared RestClient to the ICICI Direct Breeze API.
 *
 * Breeze is the only broker in this module that SIGNS each request:
 *
 *   X-Checksum: token <sha256(timestamp + <exact json body> + secretKey)>
 *
 * The checksum covers the serialized body, so it can only be computed once the
 * payload exists — that is why RestClient hands `payload` to `authHeaders`.
 * Hashing anything other than the exact bytes sent produces a signature Breeze
 * rejects, so the body is never re-serialized here.
 *
 * Breeze also expects a JSON body on GET requests, so reads pass `body: {...}`
 * like writes do.
 */
const crypto = require('crypto');
const RestClient = require('../base/RestClient');
const errors = require('./errors');
const config = require('./config');

/** Breeze wants an ISO timestamp with a literal `.000Z` millisecond field. */
function breezeTimestamp(now = new Date()) {
  return `${now.toISOString().split('.')[0]}.000Z`;
}

class BreezeHttpClient extends RestClient {
  constructor(opts = {}) {
    super({
      ...opts,
      broker: 'ICICI_DIRECT',
      baseUrl: config.BASE_URL,
      errors,
      timeouts: config.TIMEOUTS,
      authHeaders: (creds, req = {}) => {
        const timestamp = breezeTimestamp();
        // An empty body still signs as "{}" — that is what Breeze hashes for a
        // bodyless call, so the two sides must agree.
        const payload = req.payload !== undefined ? req.payload : '{}';
        const checksum = crypto
          .createHash('sha256')
          .update(timestamp + payload + (creds.refreshToken || ''))
          .digest('hex');
        return {
          'X-Checksum': `token ${checksum}`,
          'X-Timestamp': timestamp,
          'X-AppKey': creds.apiKey || '',
          'X-SessionToken': creds.accessToken || '',
          'Content-Type': 'application/json',
        };
      },
      isSuccess: (body, res) => {
        if (!res.ok) return false;
        if (!body) return true;
        // Breeze reports the real outcome in the body, often under HTTP 200.
        if (body.Error) return false;
        if (body.Status != null) return Number(body.Status) >= 200 && Number(body.Status) < 300;
        return true;
      },
      unwrap: (body) => (body && body.Success !== undefined ? body.Success : body),
    });
  }
}

module.exports = BreezeHttpClient;
module.exports.breezeTimestamp = breezeTimestamp;
