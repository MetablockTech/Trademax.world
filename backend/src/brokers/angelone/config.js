/**
 * Angel One (SmartAPI) wire configuration.
 *
 * Every Angel-specific URL, header, enum and limit lives here so an API change
 * is a config edit. Nothing outside `brokers/angelone/` imports it.
 *
 * ⚠️ Endpoint paths + field names follow Angel SmartAPI v1 as documented at
 * https://smartapi.angelone.in/docs — verify against the live API before
 * production (same caveat as every broker adapter).
 */

const BASE_URL = process.env.ANGEL_API_BASE || 'https://apiconnect.angelone.in';

module.exports = {
  BASE_URL,

  // Angel requires these on EVERY request. IPs/MAC are informational; the
  // X-PrivateKey (the user's API key) is the important one.
  STATIC_HEADERS: {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'X-UserType': 'USER',
    'X-SourceID': 'WEB',
    'X-ClientLocalIP': '127.0.0.1',
    'X-ClientPublicIP': '127.0.0.1',
    'X-MACAddress': '00:00:00:00:00:00',
  },

  ENDPOINTS: {
    LOGIN: { method: 'POST', path: '/rest/auth/angelbroking/user/v1/loginByPassword' },
    LOGOUT: { method: 'POST', path: '/rest/secure/angelbroking/user/v1/logout' },
    PROFILE: { method: 'GET', path: '/rest/secure/angelbroking/user/v1/getProfile' },
    RMS: { method: 'GET', path: '/rest/secure/angelbroking/user/v1/getRMS' }, // funds/margin

    PLACE_ORDER: { method: 'POST', path: '/rest/secure/angelbroking/order/v1/placeOrder' },
    MODIFY_ORDER: { method: 'POST', path: '/rest/secure/angelbroking/order/v1/modifyOrder' },
    CANCEL_ORDER: { method: 'POST', path: '/rest/secure/angelbroking/order/v1/cancelOrder' },
    ORDER_BOOK: { method: 'GET', path: '/rest/secure/angelbroking/order/v1/getOrderBook' },
    TRADE_BOOK: { method: 'GET', path: '/rest/secure/angelbroking/order/v1/getTradeBook' },
    POSITIONS: { method: 'GET', path: '/rest/secure/angelbroking/order/v1/getPosition' },
    HOLDINGS: { method: 'GET', path: '/rest/secure/angelbroking/portfolio/v1/getAllHolding' },
    LTP: { method: 'POST', path: '/rest/secure/angelbroking/order/v1/getLtpData' },
  },

  TIMEOUTS: { order: Number(process.env.ANGEL_ORDER_TIMEOUT_MS) || 8000, data: 7000, default: 10000 },

  // Published SmartAPI limits (approx). Kept a touch under the ceiling.
  RATE_LIMITS: {
    orders: { perSecond: 18, perMinute: 480, perHour: 4500, perDay: 6000 },
    data: { perSecond: 8, perMinute: 480 },
    nonTrading: { perSecond: 8, perMinute: 480 },
    default: { perSecond: 5 },
  },

  // ── Enum vocabulary (Angel side) ──
  EXCHANGE: { NSE: 'NSE', BSE: 'BSE', NFO: 'NFO', BFO: 'BFO', MCX: 'MCX', CDS: 'CDS', NCDEX: 'NCDEX' },
  TRANSACTION_TYPE: { BUY: 'BUY', SELL: 'SELL' },
  VARIETY: { NORMAL: 'NORMAL', STOPLOSS: 'STOPLOSS', AMO: 'AMO', ROBO: 'ROBO' },
  ORDER_TYPE: { MARKET: 'MARKET', LIMIT: 'LIMIT', STOPLOSS_LIMIT: 'STOPLOSS_LIMIT', STOPLOSS_MARKET: 'STOPLOSS_MARKET' },
  PRODUCT_TYPE: { DELIVERY: 'DELIVERY', INTRADAY: 'INTRADAY', MARGIN: 'MARGIN', CARRYFORWARD: 'CARRYFORWARD', BO: 'BO', CO: 'CO' },
  DURATION: { DAY: 'DAY', IOC: 'IOC' },
  ORDER_STATUS: {
    OPEN: 'open', COMPLETE: 'complete', REJECTED: 'rejected', CANCELLED: 'cancelled',
    PENDING: 'trigger pending', OPEN_PENDING: 'open pending', MODIFIED: 'modified',
    PART: 'partially filled',
  },
};
