/**
 * Groww API wire configuration.
 *
 * Groww is a modern bearer-token JSON API. The one shape worth noting is that
 * it wants an explicit `segment` ('CASH' | 'FNO') alongside the exchange, and
 * it wraps every response in `{ status, payload }`.
 */
const BASE_URL = process.env.GROWW_API_BASE || 'https://api.groww.in/v1';

module.exports = {
  BASE_URL,

  ENDPOINTS: {
    PLACE_ORDER: { method: 'POST', path: '/order/create' },
    MODIFY_ORDER: { method: 'POST', path: '/order/modify' },
    CANCEL_ORDER: { method: 'POST', path: '/order/cancel' },
    ORDER_BOOK: { method: 'GET', path: '/order/list' },
    ORDER_DETAIL: { method: 'GET', path: '/order/detail/:orderId' },
    TRADE_BOOK: { method: 'GET', path: '/order/trades/:orderId' },
    POSITIONS: { method: 'GET', path: '/positions/user' },
    HOLDINGS: { method: 'GET', path: '/holdings/user' },
    FUNDS: { method: 'GET', path: '/margins/detail/user' },
    QUOTE: { method: 'GET', path: '/live-data/quote' },
  },

  TIMEOUTS: { order: Number(process.env.GROWW_ORDER_TIMEOUT_MS) || 8000, data: 7000, nonTrading: 10000, default: 10000 },

  RATE_LIMITS: {
    orders: { perSecond: 5, perMinute: 150, perDay: 3000 },
    data: { perSecond: 5, perMinute: 240 },
    nonTrading: { perSecond: 5, perMinute: 240 },
    default: { perSecond: 3 },
  },

  EXCHANGE: { NSE: 'NSE', BSE: 'BSE', NFO: 'NSE', BFO: 'BSE', MCX: 'MCX' },
  // Groww splits cash from derivatives with an explicit segment field.
  SEGMENT: { NSE: 'CASH', BSE: 'CASH', NFO: 'FNO', BFO: 'FNO', MCX: 'FNO', CDS: 'CURRENCY' },
  TRANSACTION_TYPE: { BUY: 'BUY', SELL: 'SELL' },
  ORDER_TYPE: { MARKET: 'MARKET', LIMIT: 'LIMIT', SL: 'SL', SL_M: 'SL_M' },
  PRODUCT: { CNC: 'CNC', MIS: 'MIS', NRML: 'NRML' },
  VALIDITY: { DAY: 'DAY', IOC: 'IOC' },
};
