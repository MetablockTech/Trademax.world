/**
 * unifiedPortfolio.service.js — merges INTERNAL and BROKER holdings into one
 * shape so the SAME frontend pages (Positions / Portfolio) show both.
 *
 * The spec's non-negotiable: broker funds/positions are BROKER-SOURCED and
 * NEVER mixed into the internal wallet. This service reflects that:
 *   - Positions are returned in the internal Position DTO shape (so existing
 *     rendering works) but tagged `executionType: A_BOOK`, `broker`, `isBroker`
 *     so the UI can badge them and route their close through the broker.
 *   - Funds/holdings are returned as-is from the broker (a separate section),
 *     never folded into wallet balance.
 *
 * Every read here spans EVERY broker the user has connected, not just their
 * default one. A position is no less real for sitting at their second broker,
 * and this is the page that exists to show it to them.
 *
 * Everything here is BEST-EFFORT: a user with no broker, or a transient broker
 * error, simply yields an empty broker slice — the internal view is unaffected.
 */

const brokerPortfolio = require('./broker/brokerPortfolio.service');
const connectionService = require('./broker/brokerConnection.service');
const marketClassifier = require('./marketClassifier.service');
const registry = require('../brokers/registry');
const logger = require('../utils/logger');
const { EXECUTION_MODE } = require('../config/constants');
const { MARKET, CAPABILITY, USABLE_CONNECTION_STATUSES } = require('../brokers/constants');

/**
 * Every broker this user can currently be queried on.
 *
 * Deliberately NOT `connectionService.resolveForRequest`. That answers a
 * ROUTING question — "which ONE broker does this order go to?" — and it is
 * wrong here twice over:
 *   - with several usable connections and none marked default it THROWS
 *     BROKER_REQUIRED, which a portfolio read can only swallow into "no
 *     broker", showing the user ZERO broker positions;
 *   - and when there IS a default it answers with that one alone, hiding every
 *     position held at any other connected broker.
 * A portfolio wants all of them, and must never blank itself because the user
 * never picked a favourite. So read the connection list directly — exactly as
 * brokerPortfolio.allOrders already does for the unified order book.
 */
async function _usableBrokers(userId) {
  try {
    const conns = await connectionService.list(userId);
    return [...new Set((conns || [])
      .filter((c) => USABLE_CONNECTION_STATUSES.includes(c.status))
      // An expired token is a guaranteed round-trip failure — skip it rather
      // than burn a broker call on it every time the page polls. (Same test
      // resolveForRequest applies before handing a connection out.)
      .filter((c) => !(c.expiresAt && new Date(c.expiresAt).getTime() <= Date.now()))
      // One connection per (userId, broker) today, and this de-dupe is what
      // keeps that true for the synthetic position ids below. Do not drop it.
      .map((c) => c.broker))];
  } catch (e) {
    logger.warn('[unifiedPortfolio] connection lookup failed', { userId: String(userId), err: e });
    return [];
  }
}

/** Does this broker declare the capability? An unregistered code has nothing to ask. */
function _supports(broker, capability) {
  try {
    const d = registry.get(broker);
    return !d.capabilities || d.capabilities[capability] !== false;
  } catch (_) {
    return false;
  }
}

/**
 * Fan a per-broker query out across every usable connection, in parallel.
 *
 * Best-effort PER CONNECTION: one broker erroring — or a token that died
 * overnight — must not blank the others. That is the same guarantee the old
 * single-broker try/catch gave, now applied per connection because there is
 * more than one connection to give it to. Only the brokers that answered come
 * back; the rest are logged and dropped.
 *
 * @returns {Promise<Array<{broker: string, value: any}>>}
 */
async function _fanOut(userId, capability, fetch) {
  const brokers = (await _usableBrokers(userId)).filter((b) => _supports(b, capability));
  if (!brokers.length) return [];
  const settled = await Promise.allSettled(brokers.map((broker) => fetch(broker)));
  const out = [];
  settled.forEach((r, i) => {
    if (r.status === 'fulfilled') {
      out.push({ broker: brokers[i], value: r.value });
    } else {
      logger.warn('[unifiedPortfolio] broker fetch failed', {
        userId: String(userId), broker: brokers[i], capability, err: r.reason,
      });
    }
  });
  return out;
}

/**
 * Quick check: does this user have any usable broker connection?
 * `list()` sorts default-first, so this is the user's default when they have
 * one — but unlike resolveForRequest it never throws (and so never reports
 * "no broker") for a user who simply never picked one.
 */
async function hasBroker(userId) {
  const brokers = await _usableBrokers(userId);
  return brokers.length ? brokers[0] : null;
}

/**
 * Which market a broker position trades on. This was hardcoded to INDIAN,
 * which was only ever true while Dhan was the one broker — a MetaTrader
 * forex position is not an Indian one, and this tag is what a market-aware
 * filter downstream keys off.
 *
 * The position's OWN venue wins (a broker may serve more than one market);
 * the broker's declared markets are the fallback for venues that report no
 * exchange of their own. An unrecognisable pair stays null rather than being
 * guessed — a wrong tag is worse than an absent one.
 */
function _marketFor(p, broker) {
  const byExchange = marketClassifier.classifyMarket({ exchange: p.exchange });
  if (byExchange) return byExchange;
  // MetaApi reports the venue as the market itself (exchange: 'FOREX').
  const venue = String(p.exchange || '').toUpperCase();
  if (MARKET[venue]) return venue;
  let declared = [];
  try { declared = registry.get(broker).markets || []; } catch (_) { /* code not registered */ }
  return declared.length === 1 ? declared[0] : null;
}

/**
 * Map a normalized broker position → the internal Position DTO shape the
 * Positions page already renders, plus unified markers.
 */
function _toUnifiedPosition(p, broker) {
  const side = p.side === 'SELL' ? 'SELL' : 'BUY';
  return {
    // Synthetic, stable id so the frontend has a React key + can detect broker
    // rows. The BROKER CODE segment is what keeps this unique once rows from
    // several connections are merged — two brokers can both hold EURUSD, and
    // only the code tells those rows apart.
    //
    // The shape `broker:CODE:EXCHANGE:SYMBOL` is a CONTRACT, not a formatting
    // choice: orderController.closePosition parses it back positionally
    // (parts[1] = code, parts[2] = exchange, the rest = symbol) to route the
    // close to the right broker. Adding or reordering a segment silently
    // corrupts the symbol a close is sent for. Extend the DTO, not the id.
    _id: `broker:${broker}:${p.exchange || ''}:${p.symbol}`,
    symbol: p.symbol,
    exchange: p.exchange || null,
    side,
    positionSide: side === 'SELL' ? 'SHORT' : 'LONG',
    quantity: String(p.qty),
    entryPrice: String(p.averagePrice),
    markPrice: String(p.lastPrice || p.averagePrice),
    unrealizedPnl: String(p.unrealizedPnl != null ? p.unrealizedPnl : (p.pnl || 0)),
    realizedPnl: String(p.realizedPnl || 0),
    productType: p.product || 'NORMAL',
    leverage: 1,
    status: 'OPEN',
    // ── unified markers (frontend uses these to badge + route the close) ──
    executionType: EXECUTION_MODE.A_BOOK,
    broker,
    market: _marketFor(p, broker),
    isBroker: true,
    // The broker's OWN id for this position (an MT ticket). This is what a
    // hedging-safe close matches on — brokerOrder.closePosition compares it to
    // `input.positionId` — so it must ride on the row even though the
    // synthetic _id above cannot carry it without breaking that parser.
    securityId: p.securityId || null,
  };
}

/**
 * Broker positions for the unified Positions page — merged across EVERY
 * connected broker, each row tagged with the broker it came from.
 * @returns {Promise<Array>} internal-shaped position rows tagged as broker (or [])
 */
async function brokerPositions(userId, { force = false } = {}) {
  const results = await _fanOut(userId, CAPABILITY.POSITIONS,
    (broker) => brokerPortfolio.positions({ userId, broker, force }));

  const rows = [];
  for (const { broker, value } of results) {
    // Tag with the code the query actually resolved to, falling back to the one
    // we asked for. This is the code the close path parses back out of the
    // synthetic id, so it has to be the real one.
    const code = (value && value.broker) || broker;
    for (const p of (value && value.positions) || []) {
      if (Number(p.qty) === 0) continue; // flat leg — not an open position
      rows.push(_toUnifiedPosition(p, code));
    }
  }
  return rows;
}

/**
 * Broker funds — kept SEPARATE from the internal wallet (never merged), and
 * reported PER BROKER rather than for the default connection only.
 *
 * Deliberately a list, not one merged pool: two brokers are two independent
 * balances, and adding them together would invent buying power the user cannot
 * actually trade with on either account.
 *
 * @returns {Promise<Array<{broker: string, funds: object|null}>>} [] when none
 */
async function brokerFunds(userId, { force = false } = {}) {
  const results = await _fanOut(userId, CAPABILITY.FUNDS,
    (broker) => brokerPortfolio.funds({ userId, broker, force }));
  return results.map(({ broker, value }) => ({
    broker: (value && value.broker) || broker,
    funds: (value && value.funds) || null,
  }));
}

/**
 * Broker holdings (demat) — broker-sourced, separate section, merged across
 * every connection. Each row carries `broker`: a holding whose provenance was
 * lost in the merge could not be sold back through the account that holds it.
 * Brokers that declare no demat at all (every MT/forex account) are skipped
 * rather than asked and rejected.
 */
async function brokerHoldings(userId, { force = false } = {}) {
  const results = await _fanOut(userId, CAPABILITY.HOLDINGS,
    (broker) => brokerPortfolio.holdings({ userId, broker, force }));

  const rows = [];
  for (const { broker, value } of results) {
    const code = (value && value.broker) || broker;
    for (const h of (value && value.holdings) || []) rows.push({ ...h, broker: h.broker || code });
  }
  return rows;
}

module.exports = { hasBroker, brokerPositions, brokerFunds, brokerHoldings };
