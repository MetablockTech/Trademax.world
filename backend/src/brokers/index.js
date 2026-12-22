/**
 * Broker module entry point.
 *
 * ══════════════════════════════════════════════════════════════════════
 *  ADDING A BROKER — the complete checklist
 * ══════════════════════════════════════════════════════════════════════
 *   1. Create `brokers/<code>/` with an adapter extending BrokerAdapter and
 *      an `index.js` exporting a descriptor (copy `brokers/dhan/index.js`).
 *   2. Add ONE line to `_registerBrokers()` below.
 *
 *   That is the entire change. Routes, controllers, services, models, the
 *   queue, the rate limiter, the audit trail and the frontend are all
 *   broker-agnostic and discover the new broker at runtime.
 * ══════════════════════════════════════════════════════════════════════
 *
 * `init()` is called once from server.js. It is intentionally defensive: a
 * broker-module failure must NEVER prevent the platform from booting, because
 * the forex engine, crypto engine, wallet and admin do not depend on it.
 */

const registry = require('./registry');
const manager = require('./BrokerManager');
const router = require('./BrokerRouter');
const factory = require('./BrokerFactory');
const queue = require('./queue');
const marketData = require('./marketdata/MarketDataRegistry');
const constants = require('./constants');
const { BrokerError, ERROR_CODE } = require('./base/BrokerError');
const logger = require('../utils/logger');

let _initialized = false;

function _registerBrokers() {
  // ── Indian brokers ──
  // Own-API adapters.
  registry.register(require('./dhan'));
  registry.register(require('./angelone'));
  registry.register(require('./zerodha'));
  registry.register(require('./upstox'));
  registry.register(require('./fyers'));
  registry.register(require('./fivepaisa'));
  registry.register(require('./kotak'));
  registry.register(require('./icicidirect'));
  registry.register(require('./motilaloswal'));
  registry.register(require('./aliceblue'));
  registry.register(require('./groww'));
  // Brokers running on the Noren OMS, served by the shared `brokers/noren/`
  // engine — the Indian twin of the MetaApi engine below. Adding another Noren
  // broker is a base URL in noren/config.js plus a six-line descriptor.
  registry.register(require('./shoonya'));
  registry.register(require('./flattrade'));
  registry.register(require('./profitmart'));
  registry.register(require('./zebu'));

  // ── Forex / CFD brokers ──
  registry.register(require('./oanda'));
  registry.register(require('./ig'));
  // MT4/MT5 brokers via the shared MetaApi engine (brokers/metaapi/). They load
  // safely without METAAPI_TOKEN / metaapi.cloud-sdk (SDK is lazy-loaded);
  // connecting throws a clean error until both are set. Adding another MT broker
  // is a 3-line descriptor — see brokers/exness/index.js.
  registry.register(require('./pepperstone'));
  registry.register(require('./exness'));
  registry.register(require('./fxcm'));         // FXCM via MetaApi (no native REST)
  registry.register(require('./icmarkets'));
  registry.register(require('./xm'));
  registry.register(require('./fxtm'));
  registry.register(require('./hfm'));
  registry.register(require('./octa'));
  registry.register(require('./fbs'));
  registry.register(require('./avatrade'));
  registry.register(require('./vantage'));
  registry.register(require('./tickmill'));
  registry.register(require('./metatrader'));   // generic — any MT4/MT5 broker

  // ── Crypto brokers (user connects their own exchange account) ──
  // Binance and Coinbase keep hand-written adapters (they predate the shared
  // engine and work). The rest run on `brokers/crypto/` — the crypto twin of
  // the MetaApi and Noren engines: each exchange is a wire SPEC in
  // crypto/exchanges.js plus the two-line descriptor these files hold.
  registry.register(require('./binance'));
  registry.register(require('./coinbase'));
  registry.register(require('./bybit'));
  registry.register(require('./kucoin'));
  registry.register(require('./bitget'));
  registry.register(require('./kraken'));
  registry.register(require('./gateio'));
  registry.register(require('./cryptocom'));
  registry.register(require('./mexc'));
  registry.register(require('./coindcx'));

  // Every Indian broker code in constants.BROKER now has a live adapter.
  // The remaining registry gap is authentication MODE, not coverage: each
  // Indian broker is wired for MANUAL (token/session paste) only — OAuth
  // providers can be added per broker without touching this file.
}

/**
 * @param {object} [opts]
 * @param {object} [opts.broadcaster] the platform WebSocket broadcaster
 * @param {boolean} [opts.startSync]  run the reconciliation sweep
 */
function init({ broadcaster, startSync = true } = {}) {
  if (_initialized) return { initialized: true, brokers: registry.codes() };

  try {
    _registerBrokers();

    // ── Prefer IPv4 for broker API calls ──────────────────────────────
    // Broker order APIs (Dhan's especially) gate ORDER PLACEMENT to the STATIC
    // IP(s) you register in the broker dashboard. Home/office links usually
    // egress over a ROTATING temporary IPv6 (privacy extensions) whose current
    // value won't match the registered IPv6 — so orders get "Invalid IP"
    // (Dhan DH-905) even though reads succeed (reads aren't IP-gated). Pinning
    // outbound DNS to IPv4-first makes the broker consistently see your
    // registered IPv4. Safe + widely used (it was Node's default pre-v17).
    // Disable with BROKER_FORCE_IPV4=false if you registered a static IPv6.
    if (String(process.env.BROKER_FORCE_IPV4 || 'true').toLowerCase() !== 'false') {
      try {
        // PREFER IPv4 (so a broker with a registered static IPv4 sees it), but
        // KEEP Happy-Eyeballs fallback to IPv6. Forcing IPv4-only
        // (setDefaultAutoSelectFamily(false)) hangs EVERY broker call with a
        // TIMEOUT on a network whose IPv4 path is broken/slow (common on
        // consumer links). With the fallback intact, IPv4 still wins on a
        // healthy static-IP server, while dev machines fall back to IPv6 and
        // stay usable (connect/reads work; only order placement needs the
        // registered IP, which is what deploying on a static IP solves).
        require('dns').setDefaultResultOrder('ipv4first');
        logger.info('[broker] outbound DNS preference: IPv4-first (IPv6 fallback kept)');
      } catch (e) {
        logger.warn('[broker] could not set IPv4-first DNS order', { err: e });
      }
    }

    if (broadcaster) manager.setBroadcaster(broadcaster);
    manager.start();

    // Reconciliation, for BOTH order tables. There are two, and starting
    // only one left half the platform blind.
    //
    //   Order     — Trade-page orders routed to a broker (orderReconciliation)
    //   OrderSync — Broker-terminal orders                (brokerSync)
    //
    // Only the first was ever started. Every Broker-page order therefore
    // stopped at BROKER_ACCEPTED — the status we write ourselves the moment
    // the broker returns an id — and was never asked about again:
    // `lastSyncedAt` was null on every row ever placed, months old included.
    // The order really had gone to the broker, but nothing that happened to it
    // afterwards (accepted by the exchange, filled, or rejected by RMS) could
    // ever reach the screen, which is what made real orders look like dummies.
    //
    // brokerSync also carries a manual reconcile the controller exposes; that
    // path was the only thing keeping these rows alive, and it only runs when
    // somebody presses Refresh.
    if (startSync) {
      require('../services/broker/orderReconciliation.service').start();
      require('../services/broker/brokerSync.service').start();
    }

    // Encryption is checked at boot so a misconfigured box is loud in the
    // logs immediately, not at 09:15 when the first order fails. In
    // production the first connect attempt throws; here we only warn, so
    // the rest of the platform still starts.
    const encryption = require('../services/broker/tokenEncryption.service');
    if (!encryption.isConfigured()) {
      logger.warn('[broker] BROKER_ENCRYPTION_KEY is not configured — broker connections will be refused in production.');
    }

    _initialized = true;
    logger.info('[broker] module initialized', {
      brokers: registry.codes(),
      encryption: encryption.describe().configured,
      marketDataProvider: marketData.defaultProviderName(),
    });
  } catch (err) {
    // Never take the platform down over the broker module.
    logger.error('[broker] initialization failed — Indian broker features are unavailable', { err });
  }

  return { initialized: _initialized, brokers: registry.codes() };
}

async function shutdown() {
  try { require('../services/broker/orderReconciliation.service').stop(); } catch (_) { /* not started */ }
  try { require('../services/broker/brokerSync.service').stop(); } catch (_) { /* not started */ }
  try { await queue.drainAll(8000); } catch (_) { /* going down anyway */ }
  try { await manager.shutdown(); } catch (_) { /* going down anyway */ }
  _initialized = false;
}

/** Aggregate health for the admin dashboard. */
function health() {
  const encryption = require('../services/broker/tokenEncryption.service');
  return {
    initialized: _initialized,
    brokers: registry.list(),
    manager: manager.health(),
    queue: queue.stats(),
    sync: require('../services/broker/orderReconciliation.service').health(),
    cache: require('../services/broker/cache').describe(),
    encryption: encryption.describe(),
    marketData: { default: marketData.defaultProviderName(), providers: marketData.list() },
  };
}

module.exports = {
  init,
  shutdown,
  health,
  registry,
  manager,
  router,
  factory,
  queue,
  marketData,
  constants,
  BrokerError,
  ERROR_CODE,
};
