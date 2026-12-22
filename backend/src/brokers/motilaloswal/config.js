/**
 * Motilal Oswal OpenAPI wire configuration.
 *
 * Motilal is unusual in two ways:
 *   - It requires a fixed set of CLIENT-IDENTITY headers on every call
 *     (ApiKey, ClientLocalIp, ClientPublicIp, MacAddress, SourceId, osname and
 *     a MOSL User-Agent). Requests without them are rejected outright.
 *   - Quantities are sent in LOTS, not shares, via `quantityinlot`.
 */
const BASE_URL = process.env.MOTILAL_API_BASE || 'https://openapi.motilaloswal.com/rest';

module.exports = {
  BASE_URL,

  ENDPOINTS: {
    PROFILE: { method: 'POST', path: '/login/v1/getprofile' },
    FUNDS: { method: 'POST', path: '/report/v1/getreportmargindetail' },
    PLACE_ORDER: { method: 'POST', path: '/trade/v1/placeorder' },
    MODIFY_ORDER: { method: 'POST', path: '/trade/v2/modifyorder' },
    CANCEL_ORDER: { method: 'POST', path: '/trade/v1/cancelorder' },
    ORDER_BOOK: { method: 'POST', path: '/book/v1/getorderbook' },
    TRADE_BOOK: { method: 'POST', path: '/book/v1/gettradebook' },
    POSITIONS: { method: 'POST', path: '/book/v1/getposition' },
    HOLDINGS: { method: 'POST', path: '/book/v1/getdpholding' },
    QUOTE: { method: 'POST', path: '/report/v1/getltpdata' },
  },

  TIMEOUTS: { order: Number(process.env.MOTILAL_ORDER_TIMEOUT_MS) || 8000, data: 7000, nonTrading: 10000, default: 10000 },

  RATE_LIMITS: {
    orders: { perSecond: 5, perMinute: 150, perDay: 3000 },
    data: { perSecond: 5, perMinute: 200 },
    nonTrading: { perSecond: 5, perMinute: 200 },
    default: { perSecond: 3 },
  },

  EXCHANGE: { NSE: 'NSE', BSE: 'BSE', NFO: 'NSEFO', BFO: 'BSEFO', MCX: 'MCX', CDS: 'NSECD', BCD: 'BSECD' },
  TRANSACTION_TYPE: { BUY: 'BUY', SELL: 'SELL' },
  ORDER_TYPE: { MARKET: 'MARKET', LIMIT: 'LIMIT', SL: 'STOPLOSS', SL_M: 'STOPLOSS' },
  PRODUCT: { DELIVERY: 'DELIVERY', INTRADAY: 'NORMAL', MARGIN: 'NORMAL', MTF: 'MTF', BO: 'BO' },
  VALIDITY: { DAY: 'DAY', IOC: 'IOC' },

  // Identity headers Motilal demands. Overridable for a deployment behind a
  // fixed egress IP that the broker has whitelisted.
  CLIENT_LOCAL_IP: process.env.MOTILAL_CLIENT_LOCAL_IP || '127.0.0.1',
  CLIENT_PUBLIC_IP: process.env.MOTILAL_CLIENT_PUBLIC_IP || '127.0.0.1',
  MAC_ADDRESS: process.env.MOTILAL_MAC_ADDRESS || '00:00:00:00:00:00',
  SOURCE_ID: process.env.MOTILAL_SOURCE_ID || 'WEB',
  OS_NAME: process.env.MOTILAL_OS_NAME || 'Linux',
  USER_AGENT: process.env.MOTILAL_USER_AGENT || 'MOSL/V.1.1.0',
};
