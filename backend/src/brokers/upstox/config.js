/**
 * Upstox API v2 wire configuration.
 *
 * Upstox is a plain bearer-token JSON REST API, so it rides the shared
 * `base/RestClient`. Two things are worth knowing:
 *   - The access token is a DAILY OAuth token; it dies every morning.
 *   - Orders reference an `instrument_key` ("NSE_EQ|INE002A01018"), never a
 *     ticker — see SymbolResolver.
 */
const BASE_URL = process.env.UPSTOX_API_BASE || 'https://api.upstox.com/v2';

module.exports = {
  BASE_URL,
  // Hosted OAuth endpoints (used by the OAuth provider; the manual flow only
  // needs a pasted token).
  AUTHORIZE_URL: 'https://api.upstox.com/v2/login/authorization/dialog',

  ENDPOINTS: {
    TOKEN: { method: 'POST', path: '/login/authorization/token' },
    PROFILE: { method: 'GET', path: '/user/profile' },
    FUNDS: { method: 'GET', path: '/user/get-funds-and-margin' },
    PLACE_ORDER: { method: 'POST', path: '/order/place' },
    MODIFY_ORDER: { method: 'PUT', path: '/order/modify' },
    CANCEL_ORDER: { method: 'DELETE', path: '/order/cancel' },
    ORDER_BOOK: { method: 'GET', path: '/order/retrieve-all' },
    TRADES: { method: 'GET', path: '/order/trades/get-trades-for-day' },
    POSITIONS: { method: 'GET', path: '/portfolio/short-term-positions' },
    HOLDINGS: { method: 'GET', path: '/portfolio/long-term-holdings' },
    QUOTES: { method: 'GET', path: '/market-quote/quotes' },
  },

  TIMEOUTS: { order: Number(process.env.UPSTOX_ORDER_TIMEOUT_MS) || 8000, data: 7000, nonTrading: 10000, default: 10000 },

  // Upstox publishes 25 req/sec, 250/min, 1000/30min for most endpoints.
  RATE_LIMITS: {
    orders: { perSecond: 10, perMinute: 200, perDay: 3000 },
    data: { perSecond: 10, perMinute: 240 },
    nonTrading: { perSecond: 10, perMinute: 240 },
    default: { perSecond: 5 },
  },

  // Our exchange label → Upstox segment prefix in an instrument_key.
  SEGMENT: { NSE: 'NSE_EQ', BSE: 'BSE_EQ', NFO: 'NSE_FO', BFO: 'BSE_FO', MCX: 'MCX_FO', CDS: 'NSE_CD', BCD: 'BSE_CD' },

  TRANSACTION_TYPE: { BUY: 'BUY', SELL: 'SELL' },
  ORDER_TYPE: { MARKET: 'MARKET', LIMIT: 'LIMIT', SL: 'SL', SL_M: 'SL-M' },
  // Upstox products: I = intraday, D = delivery / F&O carry-forward, MTF.
  PRODUCT: { INTRADAY: 'I', DELIVERY: 'D', MTF: 'MTF' },
  VALIDITY: { DAY: 'DAY', IOC: 'IOC' },
};
