/**
 * Noren (Finvasia NorenOMS) wire configuration — SHARED by every broker that
 * runs on the Noren platform (Shoonya, Flattrade, Profitmart, Zebu, …).
 *
 * This is the Indian-broker twin of `brokers/metaapi/config.js`: one engine,
 * many brokers. Only the base URL and a few auth flags differ per broker, so
 * they live in PER_BROKER below and everything else is shared.
 *
 * ⚠️ Noren quirks reflected here — they are unlike every other broker in this
 * codebase, which is exactly why the engine is worth sharing:
 *   - EVERY call is POST, even reads.
 *   - The body is form-urlencoded as `jData=<json>&jKey=<susertoken>`.
 *   - Success/failure is in the BODY (`stat: 'Ok' | 'Not_Ok'`), not the HTTP
 *     status — a rejected order still returns HTTP 200.
 *   - Orders reference `tsym` (exchange trading symbol, e.g. "RELIANCE-EQ")
 *     plus `exch`; the numeric `token` is only needed for quotes.
 */

// Per-broker transport + auth capability. Adding another Noren broker is one
// entry here plus a 6-line descriptor — see brokers/shoonya/index.js.
const PER_BROKER = {
  SHOONYA: {
    baseUrl: process.env.SHOONYA_API_BASE || 'https://api.shoonya.com/NorenWClientTP',
    // QuickAuth = the Noren password+TOTP login that mints a session token for us.
    supportsQuickAuth: true,
    tokenNote: 'Shoonya sessions expire daily — reconnect each morning, or log in with your password + TOTP so we can mint one for you.',
  },
  FLATTRADE: {
    baseUrl: process.env.FLATTRADE_API_BASE || 'https://piconnect.flattrade.in/PiConnectTP',
    // Flattrade mints tokens through its own API-key/request-code exchange at
    // authapi.flattrade.in, NOT Noren QuickAuth — so only token-paste is offered.
    supportsQuickAuth: false,
    tokenNote: 'Generate a daily token in the Flattrade PiConnect dashboard, then paste it here.',
  },
  PROFITMART: {
    baseUrl: process.env.PROFITMART_API_BASE || 'https://profitmax.profitmart.in/NorenWClientTP',
    supportsQuickAuth: true,
    tokenNote: 'Profitmart sessions expire daily — reconnect each morning, or log in with your password + TOTP.',
  },
  ZEBU: {
    baseUrl: process.env.ZEBU_API_BASE || 'https://go.mynt.in/NorenWClientTP',
    supportsQuickAuth: true,
    tokenNote: 'Zebu (Mynt) sessions expire daily — reconnect each morning, or log in with your password + TOTP.',
  },
};

/** Transport config for one broker code. Throws for an unregistered code. */
function forBroker(code) {
  const cfg = PER_BROKER[String(code || '').toUpperCase()];
  if (!cfg) throw new Error(`noren/config: no transport configured for broker "${code}"`);
  return cfg;
}

// Every Noren endpoint is POST; the path is the whole API surface.
const ENDPOINTS = {
  LOGIN: { method: 'POST', path: '/QuickAuth' },
  LOGOUT: { method: 'POST', path: '/Logout' },
  USER_DETAILS: { method: 'POST', path: '/UserDetails' },
  PLACE_ORDER: { method: 'POST', path: '/PlaceOrder' },
  MODIFY_ORDER: { method: 'POST', path: '/ModifyOrder' },
  CANCEL_ORDER: { method: 'POST', path: '/CancelOrder' },
  ORDER_BOOK: { method: 'POST', path: '/OrderBook' },
  TRADE_BOOK: { method: 'POST', path: '/TradeBook' },
  POSITION_BOOK: { method: 'POST', path: '/PositionBook' },
  HOLDINGS: { method: 'POST', path: '/Holdings' },
  LIMITS: { method: 'POST', path: '/Limits' },
  GET_QUOTES: { method: 'POST', path: '/GetQuotes' },
  SEARCH_SCRIP: { method: 'POST', path: '/SearchScrip' },
};

module.exports = {
  PER_BROKER,
  forBroker,
  ENDPOINTS,

  APK_VERSION: process.env.NOREN_APK_VERSION || '1.0.0',
  SOURCE: 'API',

  TIMEOUTS: { order: Number(process.env.NOREN_ORDER_TIMEOUT_MS) || 8000, data: 7000, nonTrading: 10000, default: 10000 },

  // Noren does not publish hard ceilings; these mirror the other Indian
  // adapters and stay well inside what the platform tolerates.
  RATE_LIMITS: {
    orders: { perSecond: 5, perMinute: 180, perDay: 3000 },
    data: { perSecond: 5, perMinute: 300 },
    nonTrading: { perSecond: 5, perMinute: 300 },
    default: { perSecond: 3 },
  },

  EXCHANGE: { NSE: 'NSE', BSE: 'BSE', NFO: 'NFO', BFO: 'BFO', MCX: 'MCX', CDS: 'CDS', BCD: 'BCD' },
  // Noren single-letter vocabulary.
  TRANSACTION_TYPE: { BUY: 'B', SELL: 'S' },
  PRICE_TYPE: { MARKET: 'MKT', LIMIT: 'LMT', SL_LIMIT: 'SL-LMT', SL_MARKET: 'SL-MKT' },
  PRODUCT: { CNC: 'C', NRML: 'M', MIS: 'I', BRACKET: 'B', COVER: 'H' },
  RETENTION: { DAY: 'DAY', IOC: 'IOC', EOS: 'EOS' },
};
