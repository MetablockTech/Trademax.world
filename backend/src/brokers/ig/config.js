/**
 * IG Markets (IG REST API) wire configuration.
 *
 * IG auth is header-based session tokens: POST /session returns `CST` and
 * `X-SECURITY-TOKEN` response headers which are sent on every subsequent call
 * along with `X-IG-API-KEY`. Instruments are referenced by "epic" (resolved
 * from the symbol via the markets search). Verify against labs.ig.com/rest.
 */
const HOSTS = {
  demo: process.env.IG_DEMO_BASE || 'https://demo-api.ig.com/gateway/deal',
  live: process.env.IG_LIVE_BASE || 'https://api.ig.com/gateway/deal',
};

module.exports = {
  HOSTS,
  baseFor: (env) => HOSTS[String(env || 'demo').toLowerCase()] || HOSTS.demo,

  ENDPOINTS: {
    SESSION: { method: 'POST', path: '/session', version: '2' },
    ACCOUNTS: { method: 'GET', path: '/accounts', version: '1' },
    POSITIONS: { method: 'GET', path: '/positions', version: '2' },
    WORKING_ORDERS: { method: 'GET', path: '/workingorders', version: '2' },
    PLACE_POSITION: { method: 'POST', path: '/positions/otc', version: '2' },
    CLOSE_POSITION: { method: 'DELETE', path: '/positions/otc', version: '1' },
    PLACE_WORKING: { method: 'POST', path: '/workingorders/otc', version: '2' },
    DELETE_WORKING: { method: 'DELETE', path: '/workingorders/otc/:dealId', version: '2' },
    MARKETS_SEARCH: { method: 'GET', path: '/markets', version: '1' },
    MARKET: { method: 'GET', path: '/markets/:epic', version: '3' },
    ACTIVITY: { method: 'GET', path: '/history/activity', version: '3' },
  },

  TIMEOUTS: { order: Number(process.env.IG_ORDER_TIMEOUT_MS) || 8000, data: 7000, default: 10000 },
  RATE_LIMITS: {
    orders: { perSecond: 8, perMinute: 100 },
    data: { perSecond: 8, perMinute: 480 },
    nonTrading: { perSecond: 8, perMinute: 480 },
    default: { perSecond: 4 },
  },

  DIRECTION: { BUY: 'BUY', SELL: 'SELL' },
  ORDER_TYPE: { MARKET: 'MARKET', LIMIT: 'LIMIT', STOP: 'STOP', QUOTE: 'QUOTE' },
  TIME_IN_FORCE: { EXECUTE_AND_ELIMINATE: 'EXECUTE_AND_ELIMINATE', FILL_OR_KILL: 'FILL_OR_KILL', GOOD_TILL_CANCELLED: 'GOOD_TILL_CANCELLED', GOOD_TILL_DATE: 'GOOD_TILL_DATE' },
};
