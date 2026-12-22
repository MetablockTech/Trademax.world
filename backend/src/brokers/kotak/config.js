/**
 * Kotak Securities Neo API wire configuration.
 *
 * Neo quirks:
 *   - Three auth headers, not one: `Authorization: Bearer <accessToken>`,
 *     `Sid: <sessionId>` and `Auth: <viewToken>`, plus a fixed `neo-fin-key`.
 *   - Order writes take a form body carrying `jData=<json>` (the same envelope
 *     Noren uses), with heavily abbreviated field names (ts, tt, pc, pr, pt).
 *   - Every call needs the `sId` server-id query parameter.
 */
const BASE_URL = process.env.KOTAK_NEO_API_BASE || 'https://gw-napi.kotaksecurities.com';

module.exports = {
  BASE_URL,

  ENDPOINTS: {
    PLACE_ORDER: { method: 'POST', path: '/Orders/2.0/quick/order/rule/ms/place' },
    MODIFY_ORDER: { method: 'POST', path: '/Orders/2.0/quick/order/vr/modify' },
    CANCEL_ORDER: { method: 'POST', path: '/Orders/2.0/quick/order/cancel' },
    ORDER_BOOK: { method: 'GET', path: '/Orders/2.0/quick/user/orders' },
    TRADE_BOOK: { method: 'GET', path: '/Orders/2.0/quick/user/trades' },
    POSITIONS: { method: 'GET', path: '/Portfolio/1.0/portfolio/v1/positions' },
    HOLDINGS: { method: 'GET', path: '/Portfolio/1.0/portfolio/v1/holdings' },
    FUNDS: { method: 'GET', path: '/Orders/2.0/quick/user/limits' },
  },

  TIMEOUTS: { order: Number(process.env.KOTAK_ORDER_TIMEOUT_MS) || 8000, data: 7000, nonTrading: 10000, default: 10000 },

  RATE_LIMITS: {
    orders: { perSecond: 5, perMinute: 150, perDay: 3000 },
    data: { perSecond: 5, perMinute: 200 },
    nonTrading: { perSecond: 5, perMinute: 200 },
    default: { perSecond: 3 },
  },

  FIN_KEY: process.env.KOTAK_NEO_FIN_KEY || 'neotradeapi',

  // Neo addresses a segment as "<exchange>_<segment>" in lower case.
  EXCHANGE_SEGMENT: { NSE: 'nse_cm', BSE: 'bse_cm', NFO: 'nse_fo', BFO: 'bse_fo', MCX: 'mcx_fo', CDS: 'cde_fo' },
  TRANSACTION_TYPE: { BUY: 'B', SELL: 'S' },
  ORDER_TYPE: { MARKET: 'MKT', LIMIT: 'L', SL: 'SL', SL_M: 'SL-M' },
  PRODUCT: { CNC: 'CNC', MIS: 'MIS', NRML: 'NRML', CO: 'CO', BO: 'BO', MTF: 'MTF' },
  VALIDITY: { DAY: 'DAY', IOC: 'IOC' },
};
