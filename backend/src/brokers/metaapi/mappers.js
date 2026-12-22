/**
 * MetaApi (MT4/MT5) ⇄ platform translation, as a factory bound to one broker's
 * symbol suffix — `makeMappers(suffix)` returns the mapper set. Different MT
 * brokers suffix symbols differently (Exness 'm', Pepperstone '.a'), so each
 * adapter builds its own bound copy.
 *
 * MT conventions: symbols like 'EURUSD' / 'XAUUSD' (optionally suffixed), size in
 * LOTS, and enum-string types ('POSITION_TYPE_BUY', 'ORDER_TYPE_BUY_LIMIT',
 * 'DEAL_TYPE_SELL', …).
 */
const normalize = require('../base/normalize');
const { ORDER_SIDE, ORDER_TYPE, ORDER_STATUS, VALIDITY } = require('../constants');

const n = normalize.coerce.num;
const s = normalize.coerce.str;

/**
 * clientOrderId ⇄ MT clientId.
 *
 * MetaApi validates clientId against a pattern that rejects a hyphen outright:
 *   [{"parameter":"clientId","value":"PX-20260914-7E5654F1",
 *     "message":"Invalid value. Value must match required pattern."}]
 * Our ids are `PX-YYYYMMDD-XXXXXXXX` (see idempotency.service.js), so every
 * single MT order was rejected by MetaApi before it ever reached the broker.
 *
 * The swap is `-` ↔ `_`, and it is lossless in BOTH directions because our id
 * format contains no underscore. That matters more than it looks: the id is how
 * `_reconcileAfterAmbiguity` asks "did you already take this order?" after a
 * timeout, so an id that cannot survive the round trip would turn a recoverable
 * timeout into a duplicate live position.
 *
 * MetaApi caps clientId at 26 characters when a comment is also sent; ours is
 * 22, so nothing is ever truncated in practice — the cap is there so a custom
 * BROKER_ORDER_ID_PREFIX can never silently produce an invalid request.
 */
const MT_CLIENT_ID_MAX = 26;
const OUR_ID_PLATFORM = /^[A-Z]{2,4}-\d{8}-[0-9A-F]{8}$/;
const OUR_ID_MT       = /^[A-Z]{2,4}_\d{8}_[0-9A-F]{8}$/;

const toMtClientId = (id) => {
  const raw = String(id || '').trim();
  if (!raw) return null;
  // Anything outside MetaApi's alphabet becomes '_' — a caller-supplied id is
  // already format-checked upstream, this is the belt to that braces.
  return raw.replace(/[^A-Za-z0-9_]/g, '_').slice(0, MT_CLIENT_ID_MAX);
};

const fromMtClientId = (id) => {
  const raw = String(id || '').trim();
  if (!raw) return null;
  // Only ids we minted are converted back. A trade opened by hand in the MT
  // terminal carries whatever clientId the user typed — leave it alone.
  return OUR_ID_MT.test(raw) ? raw.replace(/_/g, '-') : raw;
};

/** Any MT type string containing "BUY" is a long; everything else short. */
const sideFromType = (t) => (/BUY/i.test(String(t || '')) ? ORDER_SIDE.BUY : ORDER_SIDE.SELL);

function fromOrderType(t) {
  const st = String(t || '').toUpperCase();
  if (st.includes('LIMIT')) return ORDER_TYPE.LIMIT;
  if (st.includes('STOP')) return ORDER_TYPE.SL_M;
  return ORDER_TYPE.MARKET;
}

function fromOrderState(state) {
  const st = String(state || '').toUpperCase();
  if (st.includes('FILLED')) return ORDER_STATUS.FILLED;
  if (st.includes('CANCEL') || st.includes('REJECTED') || st.includes('EXPIRED')) return ORDER_STATUS.CANCELLED;
  if (st.includes('PLACED') || st.includes('PARTIAL') || st.includes('STARTED')) return ORDER_STATUS.EXCHANGE_ACCEPTED;
  return ORDER_STATUS.BROKER_ACCEPTED;
}

module.exports = function makeMappers(symbolSuffix = '') {
  /**
   * Platform symbol → MT symbol: uppercase the base, then append the configured
   * suffix VERBATIM (suffixes like '.a' / 'm' are case-sensitive). Idempotent —
   * a symbol that already carries the suffix isn't double-suffixed.
   */
  function toMtSymbol(symbol) {
    const raw = String(symbol || '').trim();
    if (!symbolSuffix) return raw.toUpperCase();
    const base = raw.toLowerCase().endsWith(symbolSuffix.toLowerCase()) ? raw.slice(0, raw.length - symbolSuffix.length) : raw;
    return base.toUpperCase() + symbolSuffix;
  }

  /** MT symbol → platform symbol (strip the suffix, case-insensitively). */
  function fromMtSymbol(symbol) {
    const raw = String(symbol || '').trim();
    const base = symbolSuffix && raw.toLowerCase().endsWith(symbolSuffix.toLowerCase())
      ? raw.slice(0, raw.length - symbolSuffix.length)
      : raw;
    return base.toUpperCase();
  }

  return {
    toMtSymbol,
    fromMtSymbol,
    toMtClientId,
    fromMtClientId,
    sideFromType,
    fromOrderType,
    fromOrderState,

    /** MT open position → normalized position. */
    toPosition(p) {
      if (!p) return null;
      return normalize.position({
        symbol: fromMtSymbol(p.symbol),
        exchange: 'FOREX',
        side: sideFromType(p.type),
        qty: n(p.volume),
        averagePrice: n(p.openPrice),
        lastPrice: n(p.currentPrice),
        // Net P&L on the position = float profit + swap + commission.
        pnl: n(p.profit) + n(p.swap) + n(p.commission),
        unrealizedPnl: n(p.unrealizedProfit != null ? p.unrealizedProfit : p.profit),
        realizedPnl: n(p.realizedProfit),
        product: 'FOREX',
        securityId: s(p.id),
        // MT reports the live protective levels on EVERY position, and dropping
        // them made a protected position render "S/L —" — the mirror image of
        // showing a stop that was never sent, and just as dangerous: the trader
        // stacks a second stop on top, or closes in panic believing they are
        // unprotected. Passed raw on purpose; normalize's `protective` owns the
        // "0 / absent means no stop" rule so only one place decides it.
        stopLoss: p.stopLoss,
        takeProfit: p.takeProfit,
        raw: p,
      });
    },

    /** MT pending order → normalized order-book row. */
    toOrder(o) {
      if (!o) return null;
      const filled = /FILLED/i.test(String(o.state));
      return normalize.order({
        orderId: o.id,
        clientOrderId: fromMtClientId(o.clientId),
        symbol: fromMtSymbol(o.symbol),
        exchange: 'FOREX',
        side: sideFromType(o.type),
        qty: n(o.volume != null ? o.volume : o.currentVolume),
        filledQty: filled ? n(o.volume) : 0,
        price: n(o.openPrice),
        triggerPrice: n(o.stopLimitPrice != null ? o.stopLimitPrice : o.openPrice),
        orderType: fromOrderType(o.type),
        validity: VALIDITY.DAY,
        status: fromOrderState(o.state),
        createdAt: o.time,
        updatedAt: o.doneTime || o.time,
        // A pending MT order carries its own SL/TP, and they are editable in the
        // terminal after we placed it. Reporting them is what lets order
        // reconciliation replace the levels we recorded at placement with the
        // ones the broker is actually holding. Raw — see toPosition.
        stopLoss: o.stopLoss,
        takeProfit: o.takeProfit,
        raw: o,
      });
    },

    /** MT history deal → normalized trade. Balance/credit deals (no symbol) drop. */
    toTrade(d) {
      if (!d || !d.symbol) return null;
      return normalize.trade({
        tradeId: d.id,
        orderId: d.orderId,
        symbol: fromMtSymbol(d.symbol),
        exchange: 'FOREX',
        side: sideFromType(d.type),
        qty: n(d.volume),
        price: n(d.price),
        charges: n(d.commission) + n(d.swap),
        tradedAt: d.time,
        raw: d,
      });
    },

    /** MT account information → normalized funds. */
    toFunds(a) {
      if (!a) return normalize.funds({});
      return normalize.funds({
        availableCash: n(a.freeMargin),
        utilizedMargin: n(a.margin),
        totalBalance: n(a.balance),
        openingBalance: n(a.balance),
        withdrawableBalance: n(a.freeMargin),
        // equity − balance is the running float P&L on open positions.
        unrealizedPnl: n(a.equity) - n(a.balance),
        currency: s(a.currency, 'USD'),
        tradeAllowed: a.tradeAllowed,
        raw: a,
      });
    },

    /** MT symbol price (bid/ask) → normalized quote (mid as LTP). */
    toQuote(price) {
      if (!price) return null;
      const bid = n(price.bid);
      const ask = n(price.ask);
      return normalize.quote({
        symbol: fromMtSymbol(price.symbol),
        exchange: 'FOREX',
        lastPrice: bid && ask ? (bid + ask) / 2 : (bid || ask),
        bid,
        ask,
        timestamp: price.time,
        raw: price,
      });
    },
  };
};
