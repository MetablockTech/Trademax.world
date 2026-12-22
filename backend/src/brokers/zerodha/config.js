/**
 * Zerodha (Kite Connect v3) wire configuration.
 *
 * ⚠️ Kite quirks reflected here:
 *   - Orders/modify use application/x-www-form-urlencoded bodies (NOT JSON).
 *   - Auth header: `Authorization: token <api_key>:<access_token>`.
 *   - Orders reference the tradingsymbol + exchange directly (no numeric token).
 * Verify endpoint/field names against https://kite.trade/docs/connect/v3/ .
 */
const BASE_URL = process.env.KITE_API_BASE || 'https://api.kite.trade';

module.exports = {
  BASE_URL,
  LOGIN_URL: 'https://kite.zerodha.com/connect/login',
  KITE_VERSION: '3',

  ENDPOINTS: {
    SESSION: { method: 'POST', path: '/session/token' },        // request_token → access_token
    INVALIDATE: { method: 'DELETE', path: '/session/token' },
    PROFILE: { method: 'GET', path: '/user/profile' },
    MARGINS: { method: 'GET', path: '/user/margins' },
    PLACE_ORDER: { method: 'POST', path: '/orders/:variety' },
    MODIFY_ORDER: { method: 'PUT', path: '/orders/:variety/:orderId' },
    CANCEL_ORDER: { method: 'DELETE', path: '/orders/:variety/:orderId' },
    ORDERS: { method: 'GET', path: '/orders' },
    TRADES: { method: 'GET', path: '/trades' },
    POSITIONS: { method: 'GET', path: '/portfolio/positions' },
    HOLDINGS: { method: 'GET', path: '/portfolio/holdings' },
    LTP: { method: 'GET', path: '/quote/ltp' },
    OHLC: { method: 'GET', path: '/quote/ohlc' },
  },

  TIMEOUTS: { order: Number(process.env.KITE_ORDER_TIMEOUT_MS) || 8000, data: 7000, default: 10000 },

  // Published Kite limits (per second). Kept a touch under the ceiling.
  RATE_LIMITS: {
    orders: { perSecond: 8, perMinute: 200, perDay: 3000 },
    data: { perSecond: 8, perMinute: 480 },
    nonTrading: { perSecond: 8, perMinute: 480 },
    default: { perSecond: 3 },
  },

  EXCHANGE: { NSE: 'NSE', BSE: 'BSE', NFO: 'NFO', BFO: 'BFO', MCX: 'MCX', CDS: 'CDS', BCD: 'BCD' },
  TRANSACTION_TYPE: { BUY: 'BUY', SELL: 'SELL' },
  VARIETY: { REGULAR: 'regular', AMO: 'amo', CO: 'co', ICEBERG: 'iceberg' },
  ORDER_TYPE: { MARKET: 'MARKET', LIMIT: 'LIMIT', SL: 'SL', SL_M: 'SL-M' },
  PRODUCT: { CNC: 'CNC', NRML: 'NRML', MIS: 'MIS', MTF: 'MTF', CO: 'CO', BO: 'BO' },
  VALIDITY: { DAY: 'DAY', IOC: 'IOC', TTL: 'TTL' },
  ORDER_STATUS: { COMPLETE: 'COMPLETE', REJECTED: 'REJECTED', CANCELLED: 'CANCELLED', OPEN: 'OPEN', PENDING: 'TRIGGER PENDING' },
};
