/**
 * Alice Blue ANT API v2 wire configuration.
 *
 * Alice Blue quirks reflected here:
 *   - EVERY call is POST, including reads.
 *   - Auth header is `Bearer <userId> <sessionId>` — a SPACE-separated pair,
 *     not a single token.
 *   - Place-order takes an ARRAY of orders, and answers with an array.
 *   - Success is reported in the body as `stat: 'Ok' | 'Not_Ok'`.
 */
const BASE_URL = process.env.ALICEBLUE_API_BASE
  || 'https://ant.aliceblueonline.com/rest/AliceBlueAPIService/api';

module.exports = {
  BASE_URL,

  ENDPOINTS: {
    PROFILE: { method: 'POST', path: '/customer/accountDetails' },
    FUNDS: { method: 'POST', path: '/limits/getRmsLimits' },
    PLACE_ORDER: { method: 'POST', path: '/placeOrder/executePlaceOrder' },
    MODIFY_ORDER: { method: 'POST', path: '/placeOrder/modifyOrder' },
    CANCEL_ORDER: { method: 'POST', path: '/placeOrder/cancelOrder' },
    ORDER_BOOK: { method: 'POST', path: '/placeOrder/fetchOrderBook' },
    TRADE_BOOK: { method: 'POST', path: '/placeOrder/fetchTradeBook' },
    POSITIONS: { method: 'POST', path: '/positionAndHoldings/positionBook' },
    HOLDINGS: { method: 'POST', path: '/positionAndHoldings/holdings' },
    QUOTE: { method: 'POST', path: '/ScripDetails/getScripQuoteDetails' },
  },

  TIMEOUTS: { order: Number(process.env.ALICEBLUE_ORDER_TIMEOUT_MS) || 8000, data: 7000, nonTrading: 10000, default: 10000 },

  RATE_LIMITS: {
    orders: { perSecond: 5, perMinute: 180, perDay: 3000 },
    data: { perSecond: 5, perMinute: 240 },
    nonTrading: { perSecond: 5, perMinute: 240 },
    default: { perSecond: 3 },
  },

  EXCHANGE: { NSE: 'NSE', BSE: 'BSE', NFO: 'NFO', BFO: 'BFO', MCX: 'MCX', CDS: 'CDS', BCD: 'BCD' },
  TRANSACTION_TYPE: { BUY: 'BUY', SELL: 'SELL' },
  ORDER_TYPE: { MARKET: 'MKT', LIMIT: 'L', SL: 'SL', SL_M: 'SL-M' },
  PRODUCT: { CNC: 'CNC', MIS: 'MIS', NRML: 'NRML', CO: 'CO', BO: 'BO', MTF: 'MTF' },
  VALIDITY: { DAY: 'DAY', IOC: 'IOC' },
  COMPLEXITY: { REGULAR: 'regular', AMO: 'AMO', BO: 'BO', CO: 'CO' },
};
