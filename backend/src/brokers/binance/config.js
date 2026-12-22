/**
 * Binance Spot REST wire configuration.
 *
 * Auth: API key in the `X-MBX-APIKEY` header + an HMAC-SHA256 signature (over
 * the query string, keyed by the API secret) on every signed request. Binance
 * has no per-user host, so the base is global (override for the Testnet).
 *
 * NOTE: Binance Spot has no "positions" (that's a Futures concept) — a user
 * holds coin BALANCES, so we map balances → holdings and funds, positions → [].
 *
 * Field/endpoint names per https://binance-docs.github.io/apidocs/spot/en/ .
 */
module.exports = {
  baseFor: () => process.env.BINANCE_API_BASE || 'https://api.binance.com',

  ENDPOINTS: {
    PING: { method: 'GET', path: '/api/v3/ping', signed: false },
    ACCOUNT: { method: 'GET', path: '/api/v3/account', signed: true },
    NEW_ORDER: { method: 'POST', path: '/api/v3/order', signed: true },
    CANCEL_ORDER: { method: 'DELETE', path: '/api/v3/order', signed: true },
    OPEN_ORDERS: { method: 'GET', path: '/api/v3/openOrders', signed: true },
    MY_TRADES: { method: 'GET', path: '/api/v3/myTrades', signed: true },
    TICKER_PRICE: { method: 'GET', path: '/api/v3/ticker/price', signed: false },
  },

  TIMEOUTS: { order: Number(process.env.BINANCE_ORDER_TIMEOUT_MS) || 8000, data: 7000, default: 10000 },

  // Binance spot weight budget is generous; keep a safe ceiling well under it.
  RATE_LIMITS: {
    orders: { perSecond: 10, perMinute: 100 },
    data: { perSecond: 20, perMinute: 1000 },
    nonTrading: { perSecond: 20, perMinute: 1000 },
    default: { perSecond: 10 },
  },

  RECV_WINDOW: Number(process.env.BINANCE_RECV_WINDOW_MS) || 5000,

  // Binance spot order types we map onto.
  ORDER_TYPE: { MARKET: 'MARKET', LIMIT: 'LIMIT', STOP_LOSS_LIMIT: 'STOP_LOSS_LIMIT' },
  TIME_IN_FORCE: { GTC: 'GTC', IOC: 'IOC', FOK: 'FOK' },

  // Quote asset the platform's "...USD" symbols resolve to on Binance.
  QUOTE_ASSET: process.env.BINANCE_QUOTE_ASSET || 'USDT',
};
