/**
 * FYERS API v3 wire configuration.
 *
 * Two things set FYERS apart from the other bearer-token brokers:
 *   - The auth header is `<appId>:<accessToken>`, not `Bearer <token>`.
 *   - Orders use NUMERIC codes for side and order type (side 1/-1,
 *     type 1=Limit 2=Market 3=SL-M 4=SL), and a single string symbol
 *     "NSE:SBIN-EQ" instead of an exchange + ticker pair.
 */
const BASE_URL = process.env.FYERS_API_BASE || 'https://api-t1.fyers.in/api/v3';

module.exports = {
  BASE_URL,
  AUTHORIZE_URL: 'https://api-t1.fyers.in/api/v3/generate-authcode',

  ENDPOINTS: {
    PROFILE: { method: 'GET', path: '/profile' },
    FUNDS: { method: 'GET', path: '/funds' },
    PLACE_ORDER: { method: 'POST', path: '/orders/sync' },
    MODIFY_ORDER: { method: 'PATCH', path: '/orders/sync' },
    CANCEL_ORDER: { method: 'DELETE', path: '/orders/sync' },
    ORDER_BOOK: { method: 'GET', path: '/orders' },
    TRADE_BOOK: { method: 'GET', path: '/tradebook' },
    POSITIONS: { method: 'GET', path: '/positions' },
    HOLDINGS: { method: 'GET', path: '/holdings' },
    QUOTES: { method: 'GET', path: '/data/quotes' },
  },

  TIMEOUTS: { order: Number(process.env.FYERS_ORDER_TIMEOUT_MS) || 8000, data: 7000, nonTrading: 10000, default: 10000 },

  RATE_LIMITS: {
    orders: { perSecond: 8, perMinute: 180, perDay: 3000 },
    data: { perSecond: 8, perMinute: 240 },
    nonTrading: { perSecond: 8, perMinute: 240 },
    default: { perSecond: 4 },
  },

  // FYERS prefixes every symbol with our exchange label as-is.
  EXCHANGE: { NSE: 'NSE', BSE: 'BSE', NFO: 'NSE', BFO: 'BSE', MCX: 'MCX', CDS: 'NSE', BCD: 'BSE' },

  // Numeric wire codes.
  SIDE: { BUY: 1, SELL: -1 },
  ORDER_TYPE: { LIMIT: 1, MARKET: 2, SL_M: 3, SL: 4 },
  PRODUCT: { CNC: 'CNC', INTRADAY: 'INTRADAY', MARGIN: 'MARGIN', CO: 'CO', BO: 'BO', MTF: 'MTF' },
  VALIDITY: { DAY: 'DAY', IOC: 'IOC' },

  // FYERS order status is numeric too.
  STATUS: { CANCELLED: 1, TRADED: 2, REJECTED: 5, PENDING: 6, TRANSIT: 4, EXPIRED: 7 },
};
