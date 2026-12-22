/**
 * ICICI Direct Breeze API wire configuration.
 *
 * Breeze is the only broker here that SIGNS each request: every call carries
 * `X-Checksum: token <sha256(timestamp + body + secretKey)>` alongside the app
 * key and session token. It also sends a JSON body on GET requests, which is
 * unusual but required.
 */
const BASE_URL = process.env.BREEZE_API_BASE || 'https://api.icicidirect.com/breezeapi/api/v1';

module.exports = {
  BASE_URL,

  ENDPOINTS: {
    PROFILE: { method: 'GET', path: '/customerdetails' },
    FUNDS: { method: 'GET', path: '/funds' },
    PLACE_ORDER: { method: 'POST', path: '/order' },
    MODIFY_ORDER: { method: 'PUT', path: '/order' },
    CANCEL_ORDER: { method: 'DELETE', path: '/order' },
    ORDER_BOOK: { method: 'GET', path: '/order' },
    TRADE_BOOK: { method: 'GET', path: '/trades' },
    POSITIONS: { method: 'GET', path: '/portfoliopositions' },
    HOLDINGS: { method: 'GET', path: '/portfolioholdings' },
    QUOTES: { method: 'GET', path: '/quotes' },
  },

  TIMEOUTS: { order: Number(process.env.BREEZE_ORDER_TIMEOUT_MS) || 8000, data: 7000, nonTrading: 10000, default: 10000 },

  RATE_LIMITS: {
    orders: { perSecond: 5, perMinute: 100, perDay: 3000 },
    data: { perSecond: 5, perMinute: 200 },
    nonTrading: { perSecond: 5, perMinute: 200 },
    default: { perSecond: 3 },
  },

  EXCHANGE: { NSE: 'NSE', BSE: 'BSE', NFO: 'NFO', BFO: 'BFO', MCX: 'MCX', CDS: 'NDX', BCD: 'BCD' },
  ACTION: { BUY: 'buy', SELL: 'sell' },
  ORDER_TYPE: { MARKET: 'market', LIMIT: 'limit', SL: 'stoploss', SL_M: 'stoploss' },
  // Breeze names the product after the SEGMENT, not the margin bucket.
  PRODUCT: { CASH: 'cash', MARGIN: 'margin', FUTURES: 'futures', OPTIONS: 'options', MTF: 'mtf' },
  VALIDITY: { DAY: 'day', IOC: 'ioc' },
};
