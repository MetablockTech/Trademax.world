/**
 * Coinbase Advanced Trade (v3) REST wire configuration.
 *
 * Auth: an HMAC API key created in Coinbase (Settings → API). Each request
 * carries CB-ACCESS-KEY, CB-ACCESS-TIMESTAMP and CB-ACCESS-SIGN — a hex
 * HMAC-SHA256 over `timestamp + method + requestPath + body`, keyed by the
 * secret. Products are "BTC-USD"; the platform's "BTCUSD" maps to that.
 *
 * Field/endpoint names per https://docs.cdp.coinbase.com/advanced-trade/ .
 */
module.exports = {
  baseFor: () => process.env.COINBASE_API_BASE || 'https://api.coinbase.com',

  ENDPOINTS: {
    ACCOUNTS: { method: 'GET', path: '/api/v3/brokerage/accounts', signed: true },
    PLACE_ORDER: { method: 'POST', path: '/api/v3/brokerage/orders', signed: true },
    CANCEL_ORDERS: { method: 'POST', path: '/api/v3/brokerage/orders/batch_cancel', signed: true },
    LIST_ORDERS: { method: 'GET', path: '/api/v3/brokerage/orders/historical/batch', signed: true },
    LIST_FILLS: { method: 'GET', path: '/api/v3/brokerage/orders/historical/fills', signed: true },
    PRODUCT: { method: 'GET', path: '/api/v3/brokerage/products/:productId', signed: true },
  },

  TIMEOUTS: { order: Number(process.env.COINBASE_ORDER_TIMEOUT_MS) || 8000, data: 7000, default: 10000 },

  RATE_LIMITS: {
    orders: { perSecond: 10, perMinute: 300 },
    data: { perSecond: 10, perMinute: 300 },
    nonTrading: { perSecond: 10, perMinute: 300 },
    default: { perSecond: 8 },
  },

  QUOTE_ASSET: process.env.COINBASE_QUOTE_ASSET || 'USD',
};
