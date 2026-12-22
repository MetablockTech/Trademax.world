/**
 * brokerPortfolio.service.js — CQRS QUERY side.
 *
 * Queries: Positions · Funds · Orders · Holdings · Trade History · Portfolio
 *
 * Separate from the command side because the constraints are opposite:
 *   - commands must be exactly-once, durable and audited;
 *   - queries must be cheap, cacheable and safe to repeat.
 *
 * Caching (Redis when configured, in-process otherwise) exists to protect the
 * BROKER's rate limit, not ours: a portfolio screen polling every 2 seconds
 * across a few thousand users would exhaust a broker's data quota in minutes.
 * TTLs are deliberately short (2–30s) and every write invalidates the user's
 * read models immediately, so a fill is never hidden behind a stale cache.
 *
 * `force: true` (the UI's pull-to-refresh) always bypasses the cache.
 */

const router = require('../../brokers/BrokerRouter');
const cache = require('./cache');
const registry = require('../../brokers/registry');
const { BrokerError } = require('../../brokers/base/BrokerError');
const { CAPABILITY, USABLE_CONNECTION_STATUSES } = require('../../brokers/constants');

/** Resolve the connection once, then reuse it for every call in a request. */
async function _ctx({ userId, broker, requestId }) {
  const connection = await router.resolve({ userId, broker });
  return { userId, broker: connection.broker, connection, requestId };
}

const _supports = (broker, capability) => {
  const d = registry.get(broker);
  return !d.capabilities || d.capabilities[capability] !== false;
};

/**
 * `unsupportedAsEmpty` is for the screens asking "what is open?": a spot
 * account (Binance, Coinbase, …) holds coins, not positions, so the answer
 * there is an empty list, not a 501. The close paths leave it off — they need
 * the clear "does not support positions" error.
 * @returns {Promise<{broker, positions: Array}>}
 */
async function positions({ userId, broker, requestId, force = false, includeClosed = false, unsupportedAsEmpty = false }) {
  const ctx = await _ctx({ userId, broker, requestId });
  if (unsupportedAsEmpty && !_supports(ctx.broker, CAPABILITY.POSITIONS)) return { broker: ctx.broker, positions: [] };
  const key = cache.key('positions', userId, ctx.broker, includeClosed ? 'all' : 'open');
  const rows = await cache.getOrFetch(key, cache.TTL.positions,
    () => router.queries.positions(ctx, { includeClosed }), { force });
  return { broker: ctx.broker, positions: rows || [] };
}

/** @returns {Promise<{broker, holdings: Array}>} */
async function holdings({ userId, broker, requestId, force = false }) {
  const ctx = await _ctx({ userId, broker, requestId });
  const key = cache.key('holdings', userId, ctx.broker);
  const rows = await cache.getOrFetch(key, cache.TTL.holdings, () => router.queries.holdings(ctx), { force });
  return { broker: ctx.broker, holdings: rows || [] };
}

/** @returns {Promise<{broker, funds: object}>} */
async function funds({ userId, broker, requestId, force = false }) {
  const ctx = await _ctx({ userId, broker, requestId });
  const key = cache.key('funds', userId, ctx.broker);
  const row = await cache.getOrFetch(key, cache.TTL.funds, () => router.queries.funds(ctx), { force });
  return { broker: ctx.broker, funds: row };
}

/** Live order book from the broker. */
async function orders({ userId, broker, requestId, force = false, filter = {} }) {
  const ctx = await _ctx({ userId, broker, requestId });
  // A single-order lookup is never cached — it's the "did it fill?" question.
  if (filter.orderId || filter.clientOrderId) {
    return { broker: ctx.broker, orders: await router.queries.orders(ctx, filter) };
  }
  const key = cache.key('orders', userId, ctx.broker);
  const rows = await cache.getOrFetch(key, cache.TTL.orders, () => router.queries.orders(ctx, {}), { force });
  return { broker: ctx.broker, orders: rows || [] };
}

/**
 * Order book across ALL of the user's connected brokers, merged with our own
 * persisted records (OrderSync). Best-effort per broker: one broker erroring
 * (or an expired token) never blanks the others. Powers the unified trade-
 * history view so every connected broker's A-book orders show together — not
 * just the default connection's.
 *
 * @returns {Promise<{orders: Array}>} normalized order rows, each carrying `broker`.
 */
async function allOrders({ userId, requestId, force = false, broker: only, limit = 500 }) {
  const connectionService = require('./brokerConnection.service');
  const orderService = require('./brokerOrder.service');

  // Distinct brokers this user can currently be queried on. `only` narrows the
  // merge to a single broker, which is what a per-connection screen wants — it
  // still gets the merge (live book + our records), just not other brokers.
  const pick = only ? String(only).toUpperCase() : null;
  let brokers = [];
  try {
    const conns = await connectionService.list(userId);
    brokers = [...new Set((conns || [])
      .filter((c) => USABLE_CONNECTION_STATUSES.includes(c.status))
      .map((c) => c.broker))];
  } catch (_) { brokers = []; }
  if (pick) brokers = brokers.filter((b) => b === pick);

  // 1) Live order book per broker, in parallel, with isolated failures.
  const live = [];
  const settled = await Promise.allSettled(
    brokers.map((broker) => orders({ userId, broker, requestId, force }))
  );
  settled.forEach((r, i) => {
    if (r.status === 'fulfilled') {
      const code = r.value.broker || brokers[i];
      (r.value.orders || []).forEach((o) => live.push({ ...o, broker: o.broker || code }));
    }
  });

  // 2) Our own persisted records (cross-day; includes orders that failed before
  //    reaching the broker, so are in no live book).
  //
  //    This half is not optional padding — on an OTC broker it is the ONLY
  //    record of a filled market order. MetaApi's getOrders() returns PENDING
  //    orders; an MT market order becomes a position the instant it fills and
  //    leaves the order book entirely, which is why a just-placed trade showed
  //    in Portfolio while Orders said "none".
  let local = [];
  try {
    const res = await orderService.listLocalOrders({ userId, broker: pick || undefined, limit });
    local = res.orders || [];
  } catch (_) { local = []; }

  // 3) Merge + dedupe. A broker order id (scoped by broker) is the strongest
  //    key; fall back to our clientOrderId. The live row wins on a collision
  //    (it's the more current view of the same order).
  const byKey = new Map();
  const keyOf = (o) => (o.orderId ? `id:${o.broker}:${o.orderId}` : (o.clientOrderId ? `coid:${o.clientOrderId}` : null));
  let n = 0;
  for (const o of local) byKey.set(keyOf(o) || `local:${n++}`, o);
  for (const o of live) byKey.set(keyOf(o) || `live:${n++}`, o);

  const merged = [...byKey.values()].sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  return { orders: merged };
}

/** Executed-trade history. */
async function history({ userId, broker, requestId, force = false, range = {} }) {
  const ctx = await _ctx({ userId, broker, requestId });
  const key = cache.key('history', userId, ctx.broker, `${range.from || ''}_${range.to || ''}_${range.page ?? ''}${range.today ? '_today' : ''}`);
  const rows = await cache.getOrFetch(key, cache.TTL.history, () => router.queries.history(ctx, range), { force });
  return { broker: ctx.broker, trades: rows || [] };
}

/** Quotes for the order pad / watchlist. */
async function quotes({ userId, broker, requestId, instruments, mode }) {
  const ctx = await _ctx({ userId, broker, requestId });
  if (!Array.isArray(instruments) || !instruments.length) return { broker: ctx.broker, quotes: [] };
  return { broker: ctx.broker, quotes: await router.queries.quotes(ctx, instruments, { mode }) };
}

/** Exchange session status. */
async function marketStatus({ userId, broker, requestId, exchange, force = false }) {
  const ctx = await _ctx({ userId, broker, requestId });
  const key = cache.key('marketStatus', userId, ctx.broker, exchange || 'all');
  const rows = await cache.getOrFetch(key, cache.TTL.marketStatus, () => router.queries.marketStatus(ctx, exchange), { force });
  return { broker: ctx.broker, markets: rows || [] };
}

/**
 * One-shot portfolio snapshot — funds + positions + holdings in parallel.
 *
 * A partial failure does NOT fail the whole call: a user whose holdings
 * endpoint is erroring should still see their funds and positions, with the
 * broken section reported. That is the difference between a degraded screen
 * and a blank one.
 */
async function summary({ userId, broker, requestId, force = false }) {
  const ctx = await _ctx({ userId, broker, requestId });
  const code = ctx.broker;

  const run = async (capability, fn, fallback) => {
    if (!_supports(code, capability)) return { ok: false, unsupported: true, data: fallback };
    try {
      return { ok: true, data: await fn() };
    } catch (err) {
      const e = BrokerError.from(err, code);
      return { ok: false, data: fallback, error: { code: e.code, message: e.message } };
    }
  };

  const [f, p, h] = await Promise.all([
    run(CAPABILITY.FUNDS, async () => (await funds({ userId, broker: code, requestId, force })).funds, null),
    run(CAPABILITY.POSITIONS, async () => (await positions({ userId, broker: code, requestId, force })).positions, []),
    run(CAPABILITY.HOLDINGS, async () => (await holdings({ userId, broker: code, requestId, force })).holdings, []),
  ]);

  const positionsPnl = (p.data || []).reduce((sum, x) => sum + (Number(x.pnl) || 0), 0);
  const holdingsPnl = (h.data || []).reduce((sum, x) => sum + (Number(x.pnl) || 0), 0);
  const investedValue = (h.data || []).reduce((sum, x) => sum + (Number(x.investedValue) || 0), 0);
  const currentValue = (h.data || []).reduce((sum, x) => sum + (Number(x.currentValue) || 0), 0);

  return {
    broker: code,
    funds: f.data,
    positions: p.data,
    holdings: h.data,
    totals: {
      positionsPnl: +positionsPnl.toFixed(2),
      holdingsPnl: +holdingsPnl.toFixed(2),
      totalPnl: +(positionsPnl + holdingsPnl).toFixed(2),
      investedValue: +investedValue.toFixed(2),
      currentValue: +currentValue.toFixed(2),
      openPositions: (p.data || []).length,
    },
    // Only present when something degraded — the UI can show a partial banner.
    errors: [f, p, h].filter((r) => r.error).map((r) => r.error),
    generatedAt: new Date().toISOString(),
  };
}

module.exports = { positions, holdings, funds, orders, allOrders, history, quotes, marketStatus, summary };
