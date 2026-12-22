/**
 * 5paisa OpenAPI wire configuration.
 *
 * 5paisa is the odd one out among the Indian brokers:
 *   - Every request is POST and wrapped as `{ head: { key }, body: {...} }`.
 *   - Success is `body.Status === 0`; any other value is a failure, under an
 *     HTTP 200.
 *   - There is NO product enum. Delivery vs intraday is the boolean
 *     `IsIntraday`, so CO/BO/MTF simply do not exist here.
 *   - The venue is split into a one-letter Exchange (N/B/M) and an
 *     ExchangeType (C = cash, D = derivative, U = currency).
 */
const BASE_URL = process.env.FIVEPAISA_API_BASE || 'https://Openapi.5paisa.com/VendorsAPI/Service1.svc';

module.exports = {
  BASE_URL,

  ENDPOINTS: {
    PLACE_ORDER: { method: 'POST', path: '/V1/PlaceOrderRequest' },
    MODIFY_ORDER: { method: 'POST', path: '/V1/ModifyOrderRequest' },
    CANCEL_ORDER: { method: 'POST', path: '/V1/CancelOrderRequest' },
    ORDER_BOOK: { method: 'POST', path: '/V2/OrderBook' },
    TRADE_BOOK: { method: 'POST', path: '/V1/TradeBook' },
    POSITIONS: { method: 'POST', path: '/V1/NetPositionNetWise' },
    HOLDINGS: { method: 'POST', path: '/V2/Holding' },
    FUNDS: { method: 'POST', path: '/V4/Margin' },
    MARKET_FEED: { method: 'POST', path: '/MarketFeed' },
  },

  TIMEOUTS: { order: Number(process.env.FIVEPAISA_ORDER_TIMEOUT_MS) || 8000, data: 7000, nonTrading: 10000, default: 10000 },

  RATE_LIMITS: {
    orders: { perSecond: 5, perMinute: 150, perDay: 3000 },
    data: { perSecond: 5, perMinute: 200 },
    nonTrading: { perSecond: 5, perMinute: 200 },
    default: { perSecond: 3 },
  },

  APP_SOURCE: process.env.FIVEPAISA_APP_SOURCE || '',

  // Our exchange label → the 5paisa (Exchange, ExchangeType) pair.
  VENUE: {
    NSE: { exchange: 'N', exchangeType: 'C' },
    BSE: { exchange: 'B', exchangeType: 'C' },
    NFO: { exchange: 'N', exchangeType: 'D' },
    BFO: { exchange: 'B', exchangeType: 'D' },
    MCX: { exchange: 'M', exchangeType: 'D' },
    CDS: { exchange: 'N', exchangeType: 'U' },
    BCD: { exchange: 'B', exchangeType: 'U' },
  },

  TRANSACTION_TYPE: { BUY: 'B', SELL: 'S' },
  VALIDITY: { DAY: 0, IOC: 1 },
};
