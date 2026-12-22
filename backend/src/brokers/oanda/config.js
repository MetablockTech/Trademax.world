/**
 * OANDA v20 (forex/CFD) wire configuration.
 *
 * OANDA has two environments with different hosts; the environment is chosen
 * per-connection (the auth provider stores it) since one user may be on a
 * practice account and another on live. `:accountID` fills the path.
 *
 * Verify field names against https://developer.oanda.com/rest-live-v20/ .
 */
const HOSTS = {
  practice: process.env.OANDA_PRACTICE_BASE || 'https://api-fxpractice.oanda.com',
  live: process.env.OANDA_LIVE_BASE || 'https://api-fxtrade.oanda.com',
};

module.exports = {
  HOSTS,
  baseFor: (env) => HOSTS[String(env || 'practice').toLowerCase()] || HOSTS.practice,

  ENDPOINTS: {
    ACCOUNTS: { method: 'GET', path: '/v3/accounts' },
    SUMMARY: { method: 'GET', path: '/v3/accounts/:accountId/summary' },
    INSTRUMENTS: { method: 'GET', path: '/v3/accounts/:accountId/instruments' },
    PRICING: { method: 'GET', path: '/v3/accounts/:accountId/pricing' },
    PLACE_ORDER: { method: 'POST', path: '/v3/accounts/:accountId/orders' },
    REPLACE_ORDER: { method: 'PUT', path: '/v3/accounts/:accountId/orders/:orderId' },
    CANCEL_ORDER: { method: 'PUT', path: '/v3/accounts/:accountId/orders/:orderId/cancel' },
    ORDERS: { method: 'GET', path: '/v3/accounts/:accountId/orders' },
    PENDING_ORDERS: { method: 'GET', path: '/v3/accounts/:accountId/pendingOrders' },
    OPEN_POSITIONS: { method: 'GET', path: '/v3/accounts/:accountId/openPositions' },
    CLOSE_POSITION: { method: 'PUT', path: '/v3/accounts/:accountId/positions/:instrument/close' },
    TRADES: { method: 'GET', path: '/v3/accounts/:accountId/trades' },
  },

  TIMEOUTS: { order: Number(process.env.OANDA_ORDER_TIMEOUT_MS) || 8000, data: 7000, default: 10000 },

  // OANDA publishes ~120 req/s per token; keep well under.
  RATE_LIMITS: {
    orders: { perSecond: 40, perMinute: 1000 },
    data: { perSecond: 40, perMinute: 1000 },
    nonTrading: { perSecond: 40, perMinute: 1000 },
    default: { perSecond: 20 },
  },

  ORDER_TYPE: { MARKET: 'MARKET', LIMIT: 'LIMIT', STOP: 'STOP' },
  TIME_IN_FORCE: { FOK: 'FOK', IOC: 'IOC', GTC: 'GTC', DAY: 'GTD' },

  // How a platform "quantity" maps to OANDA units. Forex is quoted in UNITS
  // (100000 units = 1 standard lot). Set OANDA_UNITS_PER_LOT if your platform's
  // quantity is expressed in lots; default 1 treats quantity as raw units.
  UNITS_PER_LOT: Number(process.env.OANDA_UNITS_PER_LOT) || 1,
};
