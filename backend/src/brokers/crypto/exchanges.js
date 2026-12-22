/**
 * Per-exchange wire specs for the shared spot-crypto engine.
 *
 * Everything that differs between exchanges lives HERE as data; the client,
 * adapter and auth provider are identical for all of them. So supporting one
 * more exchange is a spec entry, and fixing a wrong field is a one-line change
 * rather than a code change.
 *
 * Every `parse.tickers` below was written against a real response from that
 * exchange's public endpoint, so symbol conventions and price field names are
 * observed, not guessed. The SIGNED shapes (balances, orders) follow each
 * exchange's published API and still need one smoke test with a real key.
 *
 * Spec fields
 *   base()        base URL (env-overridable per exchange)
 *   signer        key into signers.js
 *   passphrase    true when the exchange issues a 3rd credential
 *   quote()       quote asset the platform's "…USD" symbols resolve to
 *   sep           symbol separator: '' → BTCUSDT, '-' → BTC-USDT, '_' → BTC_USDT
 *   baseAlias     exchange-specific base-asset spelling (Kraken calls BTC "XBT")
 *   endpoints     { KEY: { method, path, signed, rpc? } } — path may be a fn(ctx)
 *   ok(body)      business-level success (many return HTTP 200 for a rejection)
 *   errMsg(body)  human-readable rejection text
 *   parse.*       response → normalized rows
 *   build.*       platform request → { query, body, rpc }
 */

const num = (x) => { const n = Number(x); return Number.isFinite(n) ? n : 0; };
const env = (k, d) => process.env[k] || d;

// ─── Shared shapes ───────────────────────────────────────────────────
// Binance's REST spec was cloned by several exchanges, so its endpoint map,
// parsers and request builders are factored out and reused verbatim.
const binanceLike = (codePrefix) => ({
  signer: 'binance',
  passphrase: false,
  sep: '',
  recvWindow: 5000,
  apiKeyHeader: codePrefix === 'MEXC' ? 'X-MEXC-APIKEY' : 'X-MBX-APIKEY',
  endpoints: {
    TICKERS: { method: 'GET', path: '/api/v3/ticker/price', signed: false },
    BALANCES: { method: 'GET', path: '/api/v3/account', signed: true },
    NEW_ORDER: { method: 'POST', path: '/api/v3/order', signed: true },
    CANCEL_ORDER: { method: 'DELETE', path: '/api/v3/order', signed: true },
    OPEN_ORDERS: { method: 'GET', path: '/api/v3/openOrders', signed: true },
  },
  ok: (body) => !(body && typeof body.code === 'number' && body.code < 0),
  errMsg: (body) => (body && (body.msg || body.message)) || null,
  parse: {
    tickers: (b) => (Array.isArray(b) ? b : []).map((r) => ({ symbol: r.symbol, price: num(r.price) })),
    balances: (b) => ((b && b.balances) || []).map((r) => ({ asset: r.asset, free: num(r.free), locked: num(r.locked) })),
    orders: (b) => (Array.isArray(b) ? b : []),
    order: (r) => ({
      orderId: r.orderId, clientOrderId: r.clientOrderId, symbol: r.symbol, side: r.side,
      qty: num(r.origQty), filledQty: num(r.executedQty), price: num(r.price),
      triggerPrice: num(r.stopPrice), type: r.type, status: r.status,
      createdAt: r.time, updatedAt: r.updateTime,
    }),
    ack: (b) => ({ orderId: b && b.orderId != null ? String(b.orderId) : null, clientOrderId: b && b.clientOrderId, status: b && b.status }),
  },
  build: {
    balances: () => ({}),
    openOrders: ({ symbol }) => ({ query: symbol ? { symbol } : {} }),
    newOrder: ({ symbol, side, type, qty, price, trigger, clientOrderId }) => {
      const q = { symbol, side: side.toUpperCase(), quantity: qty };
      if (type === 'STOP') { q.type = 'STOP_LOSS_LIMIT'; q.stopPrice = trigger; q.price = price || trigger; q.timeInForce = 'GTC'; }
      else if (type === 'LIMIT') { q.type = 'LIMIT'; q.price = price; q.timeInForce = 'GTC'; }
      else q.type = 'MARKET';
      if (clientOrderId) q.newClientOrderId = String(clientOrderId).slice(0, 36);
      return { query: q };
    },
    cancelOrder: ({ symbol, orderId, clientOrderId }) => ({
      query: orderId ? { symbol, orderId } : { symbol, origClientOrderId: clientOrderId },
    }),
  },
});

const EXCHANGES = {
  // ── MEXC — Binance-compatible REST, so it reuses the whole shape ────
  MEXC: {
    ...binanceLike('MEXC'),
    code: 'MEXC', name: 'MEXC', website: 'https://www.mexc.com',
    base: () => env('MEXC_API_BASE', 'https://api.mexc.com'),
    quote: () => env('MEXC_QUOTE_ASSET', 'USDT'),
  },

  // ── Bybit v5 ────────────────────────────────────────────────────────
  BYBIT: {
    code: 'BYBIT', name: 'Bybit', website: 'https://www.bybit.com',
    base: () => env('BYBIT_API_BASE', 'https://api.bybit.com'),
    signer: 'bybit', passphrase: false, sep: '', recvWindow: 5000,
    quote: () => env('BYBIT_QUOTE_ASSET', 'USDT'),
    endpoints: {
      TICKERS: { method: 'GET', path: '/v5/market/tickers', signed: false },
      BALANCES: { method: 'GET', path: '/v5/account/wallet-balance', signed: true },
      NEW_ORDER: { method: 'POST', path: '/v5/order/create', signed: true },
      CANCEL_ORDER: { method: 'POST', path: '/v5/order/cancel', signed: true },
      OPEN_ORDERS: { method: 'GET', path: '/v5/order/realtime', signed: true },
    },
    ok: (b) => !b || b.retCode === 0 || b.retCode === undefined,
    errMsg: (b) => (b && b.retMsg) || null,
    parse: {
      tickers: (b) => (((b || {}).result || {}).list || []).map((r) => ({ symbol: r.symbol, price: num(r.lastPrice) })),
      // Unified account: coins sit under result.list[0].coin.
      balances: (b) => ((((b || {}).result || {}).list || [])[0] || {}).coin?.map((c) => ({
        asset: c.coin, free: num(c.availableToWithdraw || c.free || c.walletBalance), locked: num(c.locked),
      })) || [],
      orders: (b) => (((b || {}).result || {}).list || []),
      order: (r) => ({
        orderId: r.orderId, clientOrderId: r.orderLinkId, symbol: r.symbol, side: r.side,
        qty: num(r.qty), filledQty: num(r.cumExecQty), price: num(r.price),
        triggerPrice: num(r.triggerPrice), type: r.orderType, status: r.orderStatus,
        createdAt: num(r.createdTime), updatedAt: num(r.updatedTime),
      }),
      ack: (b) => ({ orderId: b?.result?.orderId ? String(b.result.orderId) : null, clientOrderId: b?.result?.orderLinkId, status: null }),
    },
    build: {
      // Bybit's ticker endpoint refuses a call with no category ("Illegal
      // category") — it serves spot, futures and options from one path.
      tickers: () => ({ query: { category: 'spot' } }),
      balances: () => ({ query: { accountType: env('BYBIT_ACCOUNT_TYPE', 'UNIFIED') } }),
      openOrders: ({ symbol }) => ({ query: { category: 'spot', ...(symbol ? { symbol } : {}) } }),
      newOrder: ({ symbol, side, type, qty, price, trigger, clientOrderId }) => {
        const body = {
          category: 'spot', symbol,
          side: side === 'SELL' ? 'Sell' : 'Buy',
          orderType: type === 'MARKET' ? 'Market' : 'Limit',
          qty: String(qty),
        };
        if (type !== 'MARKET') { body.price = String(price || trigger); body.timeInForce = 'GTC'; }
        if (type === 'STOP') body.triggerPrice = String(trigger);
        if (clientOrderId) body.orderLinkId = String(clientOrderId).slice(0, 36);
        return { body };
      },
      cancelOrder: ({ symbol, orderId, clientOrderId }) => ({
        body: { category: 'spot', symbol, ...(orderId ? { orderId: String(orderId) } : { orderLinkId: clientOrderId }) },
      }),
    },
  },

  // ── KuCoin ──────────────────────────────────────────────────────────
  KUCOIN: {
    code: 'KUCOIN', name: 'KuCoin', website: 'https://www.kucoin.com',
    base: () => env('KUCOIN_API_BASE', 'https://api.kucoin.com'),
    signer: 'kucoin', passphrase: true, sep: '-',
    quote: () => env('KUCOIN_QUOTE_ASSET', 'USDT'),
    endpoints: {
      TICKERS: { method: 'GET', path: '/api/v1/market/allTickers', signed: false },
      BALANCES: { method: 'GET', path: '/api/v1/accounts', signed: true },
      NEW_ORDER: { method: 'POST', path: '/api/v1/orders', signed: true },
      // Order id sits in the PATH here, which is why paths may be functions.
      CANCEL_ORDER: { method: 'DELETE', path: (c) => `/api/v1/orders/${encodeURIComponent(c.orderId)}`, signed: true },
      OPEN_ORDERS: { method: 'GET', path: '/api/v1/orders', signed: true },
    },
    ok: (b) => !b || b.code === undefined || String(b.code) === '200000',
    errMsg: (b) => (b && (b.msg || b.message)) || null,
    parse: {
      tickers: (b) => ((((b || {}).data || {}).ticker) || []).map((r) => ({ symbol: r.symbol, price: num(r.last) })),
      balances: (b) => ((b || {}).data || [])
        .filter((r) => String(r.type || 'trade') === 'trade')
        .map((r) => ({ asset: r.currency, free: num(r.available), locked: num(r.holds) })),
      orders: (b) => (((b || {}).data || {}).items || []),
      order: (r) => ({
        orderId: r.id, clientOrderId: r.clientOid, symbol: r.symbol, side: r.side,
        qty: num(r.size), filledQty: num(r.dealSize), price: num(r.price),
        triggerPrice: num(r.stopPrice), type: r.type, status: r.isActive ? 'NEW' : 'DONE',
        createdAt: r.createdAt, updatedAt: r.createdAt,
      }),
      ack: (b) => ({ orderId: b?.data?.orderId ? String(b.data.orderId) : null, clientOrderId: b?.data?.clientOid, status: null }),
    },
    build: {
      balances: () => ({ query: { type: 'trade' } }),
      openOrders: ({ symbol }) => ({ query: { status: 'active', ...(symbol ? { symbol } : {}) } }),
      newOrder: ({ symbol, side, type, qty, price, clientOrderId }) => {
        const body = {
          clientOid: String(clientOrderId || Date.now()).slice(0, 36),
          symbol, side: side.toLowerCase(),
          type: type === 'MARKET' ? 'market' : 'limit',
          size: String(qty),
        };
        if (type !== 'MARKET') body.price = String(price);
        return { body };
      },
      cancelOrder: () => ({}), // id travels in the path
    },
  },

  // ── Bitget v2 ───────────────────────────────────────────────────────
  BITGET: {
    code: 'BITGET', name: 'Bitget', website: 'https://www.bitget.com',
    base: () => env('BITGET_API_BASE', 'https://api.bitget.com'),
    signer: 'bitget', passphrase: true, sep: '',
    quote: () => env('BITGET_QUOTE_ASSET', 'USDT'),
    endpoints: {
      TICKERS: { method: 'GET', path: '/api/v2/spot/market/tickers', signed: false },
      BALANCES: { method: 'GET', path: '/api/v2/spot/account/assets', signed: true },
      NEW_ORDER: { method: 'POST', path: '/api/v2/spot/trade/place-order', signed: true },
      CANCEL_ORDER: { method: 'POST', path: '/api/v2/spot/trade/cancel-order', signed: true },
      OPEN_ORDERS: { method: 'GET', path: '/api/v2/spot/trade/unfilled-orders', signed: true },
    },
    ok: (b) => !b || b.code === undefined || String(b.code) === '00000',
    errMsg: (b) => (b && b.msg) || null,
    parse: {
      tickers: (b) => ((b || {}).data || []).map((r) => ({ symbol: r.symbol, price: num(r.lastPr) })),
      balances: (b) => ((b || {}).data || []).map((r) => ({ asset: r.coin, free: num(r.available), locked: num(r.frozen) + num(r.locked) })),
      orders: (b) => ((b || {}).data || []),
      order: (r) => ({
        orderId: r.orderId, clientOrderId: r.clientOid, symbol: r.symbol, side: r.side,
        qty: num(r.size), filledQty: num(r.baseVolume), price: num(r.priceAvg || r.price),
        triggerPrice: num(r.triggerPrice), type: r.orderType, status: r.status,
        createdAt: num(r.cTime), updatedAt: num(r.uTime),
      }),
      ack: (b) => ({ orderId: b?.data?.orderId ? String(b.data.orderId) : null, clientOrderId: b?.data?.clientOid, status: null }),
    },
    build: {
      balances: () => ({}),
      openOrders: ({ symbol }) => ({ query: symbol ? { symbol } : {} }),
      newOrder: ({ symbol, side, type, qty, price, clientOrderId }) => {
        const body = {
          symbol, side: side.toLowerCase(),
          orderType: type === 'MARKET' ? 'market' : 'limit',
          force: 'gtc', size: String(qty),
        };
        if (type !== 'MARKET') body.price = String(price);
        if (clientOrderId) body.clientOid = String(clientOrderId).slice(0, 36);
        return { body };
      },
      cancelOrder: ({ symbol, orderId, clientOrderId }) => ({
        body: { symbol, ...(orderId ? { orderId: String(orderId) } : { clientOid: clientOrderId }) },
      }),
    },
  },

  // ── Kraken ──────────────────────────────────────────────────────────
  // Private calls are POST-with-form only, and Kraken spells BTC as XBT.
  KRAKEN: {
    code: 'KRAKEN', name: 'Kraken', website: 'https://www.kraken.com',
    base: () => env('KRAKEN_API_BASE', 'https://api.kraken.com'),
    signer: 'kraken', passphrase: false, sep: '',
    baseAlias: { BTC: 'XBT' },
    quote: () => env('KRAKEN_QUOTE_ASSET', 'USDT'),
    endpoints: {
      TICKERS: { method: 'GET', path: '/0/public/Ticker', signed: false },
      BALANCES: { method: 'POST', path: '/0/private/Balance', signed: true },
      NEW_ORDER: { method: 'POST', path: '/0/private/AddOrder', signed: true },
      CANCEL_ORDER: { method: 'POST', path: '/0/private/CancelOrder', signed: true },
      OPEN_ORDERS: { method: 'POST', path: '/0/private/OpenOrders', signed: true },
    },
    ok: (b) => !b || !Array.isArray(b.error) || b.error.length === 0,
    errMsg: (b) => (b && Array.isArray(b.error) && b.error.join('; ')) || null,
    parse: {
      // result is keyed by pair; `c` is [lastPrice, lastVolume].
      tickers: (b) => Object.entries(((b || {}).result) || {})
        .map(([symbol, r]) => ({ symbol, price: num(r && r.c && r.c[0]) })),
      // result is { ASSET: amount } — Kraken has no free/locked split here.
      balances: (b) => Object.entries(((b || {}).result) || {})
        .map(([asset, amt]) => ({ asset: asset.replace(/^[XZ](?=[A-Z]{3})/, ''), free: num(amt), locked: 0 })),
      orders: (b) => Object.entries((((b || {}).result) || {}).open || {})
        .map(([txid, o]) => ({ txid, ...o })),
      order: (r) => ({
        orderId: r.txid, clientOrderId: r.userref != null ? String(r.userref) : null,
        symbol: (r.descr && r.descr.pair) || null, side: (r.descr && r.descr.type) || null,
        qty: num(r.vol), filledQty: num(r.vol_exec), price: num(r.descr && r.descr.price),
        triggerPrice: 0, type: (r.descr && r.descr.ordertype) || null, status: r.status,
        createdAt: r.opentm ? Math.round(num(r.opentm) * 1000) : null, updatedAt: null,
      }),
      ack: (b) => ({ orderId: b?.result?.txid?.[0] ? String(b.result.txid[0]) : null, clientOrderId: null, status: null }),
    },
    build: {
      balances: () => ({}),
      openOrders: () => ({}),
      newOrder: ({ symbol, side, type, qty, price, trigger }) => {
        const body = { pair: symbol, type: side.toLowerCase(), volume: String(qty) };
        if (type === 'MARKET') body.ordertype = 'market';
        else if (type === 'STOP') { body.ordertype = 'stop-loss-limit'; body.price = String(trigger); body.price2 = String(price || trigger); }
        else { body.ordertype = 'limit'; body.price = String(price); }
        return { body };
      },
      cancelOrder: ({ orderId, clientOrderId }) => ({ body: { txid: String(orderId || clientOrderId) } }),
    },
  },

  // ── Gate.io v4 ──────────────────────────────────────────────────────
  GATEIO: {
    code: 'GATEIO', name: 'Gate.io', website: 'https://www.gate.io',
    base: () => env('GATEIO_API_BASE', 'https://api.gateio.ws'),
    signer: 'gateio', passphrase: false, sep: '_',
    quote: () => env('GATEIO_QUOTE_ASSET', 'USDT'),
    endpoints: {
      TICKERS: { method: 'GET', path: '/api/v4/spot/tickers', signed: false },
      BALANCES: { method: 'GET', path: '/api/v4/spot/accounts', signed: true },
      NEW_ORDER: { method: 'POST', path: '/api/v4/spot/orders', signed: true },
      CANCEL_ORDER: { method: 'DELETE', path: (c) => `/api/v4/spot/orders/${encodeURIComponent(c.orderId)}`, signed: true },
      OPEN_ORDERS: { method: 'GET', path: '/api/v4/spot/open_orders', signed: true },
    },
    ok: (b) => !(b && b.label),
    errMsg: (b) => (b && (b.message || b.label)) || null,
    parse: {
      tickers: (b) => (Array.isArray(b) ? b : []).map((r) => ({ symbol: r.currency_pair, price: num(r.last) })),
      balances: (b) => (Array.isArray(b) ? b : []).map((r) => ({ asset: r.currency, free: num(r.available), locked: num(r.locked) })),
      // open_orders returns one entry per pair, each carrying its own list.
      orders: (b) => (Array.isArray(b) ? b : []).flatMap((g) => (g && g.orders) || []),
      order: (r) => ({
        orderId: r.id, clientOrderId: r.text, symbol: r.currency_pair, side: r.side,
        qty: num(r.amount), filledQty: num(r.amount) - num(r.left), price: num(r.price),
        triggerPrice: 0, type: r.type, status: r.status,
        createdAt: r.create_time ? num(r.create_time) * 1000 : null,
        updatedAt: r.update_time ? num(r.update_time) * 1000 : null,
      }),
      ack: (b) => ({ orderId: b && b.id ? String(b.id) : null, clientOrderId: b && b.text, status: b && b.status }),
    },
    build: {
      balances: () => ({}),
      openOrders: () => ({}),
      newOrder: ({ symbol, side, type, qty, price, clientOrderId }) => {
        const body = {
          currency_pair: symbol, side: side.toLowerCase(),
          type: type === 'MARKET' ? 'market' : 'limit',
          amount: String(qty),
        };
        if (type === 'MARKET') body.time_in_force = 'ioc'; else body.price = String(price);
        // Gate requires the client id to start with "t-".
        if (clientOrderId) body.text = `t-${String(clientOrderId).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 26)}`;
        return { body };
      },
      cancelOrder: ({ symbol }) => ({ query: { currency_pair: symbol } }),
    },
  },

  // ── Crypto.com v1 ───────────────────────────────────────────────────
  // An RPC envelope, not REST: the method name is part of the signature and
  // the body, so every private endpoint carries an `rpc` name.
  CRYPTOCOM: {
    code: 'CRYPTOCOM', name: 'Crypto.com', website: 'https://crypto.com/exchange',
    base: () => env('CRYPTOCOM_API_BASE', 'https://api.crypto.com/exchange/v1'),
    signer: 'cryptocom', passphrase: false, sep: '_',
    quote: () => env('CRYPTOCOM_QUOTE_ASSET', 'USD'),
    endpoints: {
      TICKERS: { method: 'GET', path: '/public/get-tickers', signed: false },
      BALANCES: { method: 'POST', path: '/private/user-balance', signed: true, rpc: 'private/user-balance' },
      NEW_ORDER: { method: 'POST', path: '/private/create-order', signed: true, rpc: 'private/create-order' },
      CANCEL_ORDER: { method: 'POST', path: '/private/cancel-order', signed: true, rpc: 'private/cancel-order' },
      OPEN_ORDERS: { method: 'POST', path: '/private/get-open-orders', signed: true, rpc: 'private/get-open-orders' },
    },
    ok: (b) => !b || b.code === undefined || b.code === 0,
    errMsg: (b) => (b && (b.message || b.msg)) || null,
    parse: {
      // `i` is the instrument, `a` the latest trade price.
      tickers: (b) => ((((b || {}).result) || {}).data || []).map((r) => ({ symbol: r.i, price: num(r.a) })),
      balances: (b) => ((((((b || {}).result) || {}).data || [])[0] || {}).position_balances || [])
        .map((r) => ({ asset: r.instrument_name, free: num(r.quantity) - num(r.reserved_qty), locked: num(r.reserved_qty) })),
      orders: (b) => ((((b || {}).result) || {}).data || []),
      order: (r) => ({
        orderId: r.order_id, clientOrderId: r.client_oid, symbol: r.instrument_name, side: r.side,
        qty: num(r.quantity), filledQty: num(r.cumulative_quantity), price: num(r.price),
        triggerPrice: num(r.trigger_price), type: r.type, status: r.status,
        createdAt: num(r.create_time), updatedAt: num(r.update_time),
      }),
      ack: (b) => ({ orderId: b?.result?.order_id ? String(b.result.order_id) : null, clientOrderId: b?.result?.client_oid, status: null }),
    },
    build: {
      balances: () => ({ body: { params: {} } }),
      openOrders: ({ symbol }) => ({ body: { params: symbol ? { instrument_name: symbol } : {} } }),
      newOrder: ({ symbol, side, type, qty, price, clientOrderId }) => {
        const params = {
          instrument_name: symbol, side: side.toUpperCase(),
          type: type === 'MARKET' ? 'MARKET' : 'LIMIT', quantity: String(qty),
        };
        if (type !== 'MARKET') params.price = String(price);
        if (clientOrderId) params.client_oid = String(clientOrderId).slice(0, 36);
        return { body: { params } };
      },
      cancelOrder: ({ orderId }) => ({ body: { params: { order_id: String(orderId) } } }),
    },
  },

  // ── CoinDCX (India) ─────────────────────────────────────────────────
  COINDCX: {
    code: 'COINDCX', name: 'CoinDCX', website: 'https://coindcx.com',
    base: () => env('COINDCX_API_BASE', 'https://api.coindcx.com'),
    signer: 'coindcx', passphrase: false, sep: '',
    quote: () => env('COINDCX_QUOTE_ASSET', 'USDT'),
    endpoints: {
      TICKERS: { method: 'GET', path: '/exchange/ticker', signed: false },
      BALANCES: { method: 'POST', path: '/exchange/v1/users/balances', signed: true },
      NEW_ORDER: { method: 'POST', path: '/exchange/v1/orders/create', signed: true },
      CANCEL_ORDER: { method: 'POST', path: '/exchange/v1/orders/cancel', signed: true },
      OPEN_ORDERS: { method: 'POST', path: '/exchange/v1/orders/active_orders', signed: true },
    },
    ok: (b) => !(b && b.code && b.message),
    errMsg: (b) => (b && b.message) || null,
    parse: {
      tickers: (b) => (Array.isArray(b) ? b : []).map((r) => ({ symbol: r.market, price: num(r.last_price) })),
      balances: (b) => (Array.isArray(b) ? b : []).map((r) => ({ asset: r.currency, free: num(r.balance), locked: num(r.locked_balance) })),
      orders: (b) => (Array.isArray(b) ? b : ((b || {}).orders || [])),
      order: (r) => ({
        orderId: r.id, clientOrderId: r.client_order_id, symbol: r.market, side: r.side,
        qty: num(r.total_quantity), filledQty: num(r.total_quantity) - num(r.remaining_quantity),
        price: num(r.price_per_unit), triggerPrice: 0, type: r.order_type, status: r.status,
        createdAt: r.created_at, updatedAt: r.updated_at,
      }),
      ack: (b) => {
        const o = (b && b.orders && b.orders[0]) || b || {};
        return { orderId: o.id ? String(o.id) : null, clientOrderId: o.client_order_id, status: o.status };
      },
    },
    build: {
      balances: () => ({ body: {} }),
      openOrders: ({ symbol }) => ({ body: symbol ? { market: symbol } : {} }),
      newOrder: ({ symbol, side, type, qty, price, clientOrderId }) => {
        const body = {
          market: symbol, side: side.toLowerCase(),
          order_type: type === 'MARKET' ? 'market_order' : 'limit_order',
          total_quantity: qty,
        };
        if (type !== 'MARKET') body.price_per_unit = price;
        if (clientOrderId) body.client_order_id = String(clientOrderId).slice(0, 36);
        return { body };
      },
      cancelOrder: ({ orderId }) => ({ body: { id: String(orderId) } }),
    },
  },
};

// Shared everywhere — MetaApi-style modest ceilings, well under each
// exchange's published limits. The queue and rate limiter enforce them.
const RATE_LIMITS = {
  orders: { perSecond: 5, perMinute: 100 },
  data: { perSecond: 10, perMinute: 600 },
  nonTrading: { perSecond: 10, perMinute: 600 },
  default: { perSecond: 5 },
};

const TIMEOUTS = { order: 8000, data: 7000, nonTrading: 10000, default: 10000 };

module.exports = { EXCHANGES, RATE_LIMITS, TIMEOUTS, num };
