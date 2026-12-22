/**
 * MotilalHttpClient — binds the shared RestClient to the Motilal OpenAPI.
 *
 * Motilal rejects any request missing its client-identity headers, so they are
 * attached on every call. Failure is reported as `status: 'ERROR'` in the body
 * under an HTTP 200.
 */
const RestClient = require('../base/RestClient');
const errors = require('./errors');
const config = require('./config');

class MotilalHttpClient extends RestClient {
  constructor(opts = {}) {
    super({
      ...opts,
      broker: 'MOTILAL_OSWAL',
      baseUrl: config.BASE_URL,
      errors,
      timeouts: config.TIMEOUTS,
      authHeaders: (creds) => ({
        Authorization: creds.accessToken,
        // apiKey holds the Motilal API key — see MotilalAuthProvider.
        ApiKey: creds.apiKey,
        ClientLocalIp: config.CLIENT_LOCAL_IP,
        ClientPublicIp: config.CLIENT_PUBLIC_IP,
        MacAddress: config.MAC_ADDRESS,
        SourceId: config.SOURCE_ID,
        osname: config.OS_NAME,
        'User-Agent': config.USER_AGENT,
        vendorinfo: creds.brokerClientId || '',
      }),
      isSuccess: (body, res) => res.ok && (!body || String(body.status || '').toUpperCase() !== 'ERROR'),
      unwrap: (body) => body,
    });
  }
}

module.exports = MotilalHttpClient;
