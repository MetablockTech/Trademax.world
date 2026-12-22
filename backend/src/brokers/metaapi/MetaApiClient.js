/**
 * MetaApiClient — thin wrapper over the `metaapi.cloud-sdk` RPC surface, shared
 * by every MT4/MT5 broker (Pepperstone, Exness, …). Instantiated per-adapter
 * with the broker code purely so thrown errors carry the right label; the heavy
 * state (SDK client + RPC connection cache) lives at MODULE scope and is shared
 * across all brokers — MetaApi account ids are globally unique, and one SDK
 * client serves them all.
 *
 * Design notes:
 *   - The SDK is LAZY-required inside `_sdk()`, never at module top. `brokers/
 *     index.js` requires every adapter at boot; a top-level require of the
 *     optional `metaapi.cloud-sdk` would crash the whole module when the package
 *     isn't installed. Lazy-loading keeps the platform booting and turns "not
 *     installed" into a clean per-call BrokerError.
 *   - RPC connections are cached per accountId so we don't redeploy/reconnect on
 *     every request (slow AND costly — MetaApi bills for deployment time).
 *   - No secret is logged or returned. The MetaApi token comes from env; an MT
 *     password only ever passes through `provision()` to MetaApi.
 */
const crypto = require('crypto');
const config = require('./config');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');

// Everything MetaApi told us about a failure, untruncated — the throttle notice
// below is matched against this, so trimming it first could hide the match.
function _rawReason(err) {
  if (!err) return 'unknown error';
  const parts = [];
  if (err.message) parts.push(String(err.message));
  const d = err.details || (err.response && (err.response.data || err.response.body));
  if (d && d !== err.message) {
    try { parts.push(typeof d === 'string' ? d : JSON.stringify(d)); } catch (_) { /* ignore */ }
  }
  return parts.join(' — ') || 'unknown error';
}

// Pull the actual reason out of a MetaApi SDK error so the user sees WHY the
// connect failed (invalid token, unknown server, bad login…) instead of a
// generic "something went wrong". A password is never part of an SDK error.
const _reason = (err) => _rawReason(err).slice(0, 240);

/**
 * Provision lockout guard.
 *
 * MetaApi validates login/password/server against the broker BEFORE it creates
 * the account, and locks a (login, server) pair for an hour after a handful of
 * rejections — "…has been rejected too many times recently… retry in 1 hour".
 * Attempts made DURING that window can refresh it, so a user who keeps pressing
 * Connect stays locked indefinitely. We therefore refuse locally rather than
 * forward the attempt, in two tiers:
 *
 *   hard — MetaApi said it is locked. Blocks every attempt on that (login,
 *          server), because the lock is not about the password.
 *   soft — an ordinary rejection. Blocks only a re-submit of the SAME triple,
 *          so fixing a typo lets the user retry straight away.
 *
 * Passwords are only ever compared as a truncated digest, never held in memory
 * as plaintext and never logged. State is per-process and deliberately not
 * persisted — a restart clearing it is harmless, MetaApi still owns the truth.
 */
const _guard = {
  _hits: new Map(),

  key: (platform, server, login) => `${platform}|${String(server).trim().toLowerCase()}|${String(login).trim()}`,
  hash: (password) => crypto.createHash('sha256').update(String(password)).digest('hex').slice(0, 16),
  reset() { this._hits.clear(); },
  clear(key) { this._hits.delete(key); },

  // Broker-side conditions that no retry can clear — only new credentials can.
  // MetaApi bills for repeats of these ("reserves the right to apply charges for
  // each excessive occurrence"), so resending the same password is not merely
  // futile, it costs money.
  _STICKY: /password to be changed|change the MT account password|password has expired/i,

  /** Which tier this failure belongs to: hard | sticky | soft. */
  tierFor(text) {
    if (config.lockoutMinutes() && /rejected too many times/i.test(text)) return 'hard';
    if (config.stickyHours() && this._STICKY.test(text)) return 'sticky';
    return 'soft';
  },

  /** How long that tier holds an attempt back, in ms. 0 = tier disabled. */
  windowMs(tier, text) {
    if (tier === 'hard') {
      // Prefer the deadline MetaApi itself quotes ("retry in 1 hour").
      const m = /retry in (\d+)\s*(hour|min)/i.exec(text);
      const minutes = m ? Number(m[1]) * (/hour/i.test(m[2]) ? 60 : 1) : config.lockoutMinutes();
      return minutes * 60000;
    }
    if (tier === 'sticky') return config.stickyHours() * 3600000;
    return config.rejectCooldownSeconds() * 1000;
  },

  /** Remember a rejection so the next identical attempt never reaches MetaApi. */
  record(key, credHash, text) {
    const tier = this.tierFor(text);
    const ms = this.windowMs(tier, text);
    if (ms > 0) this._hits.set(key, { until: Date.now() + ms, tier, credHash });
  },

  /** Throw if this attempt is still held back. No-op once the window passes. */
  check(broker, key, credHash) {
    const hit = this._hits.get(key);
    if (!hit) return;
    const left = hit.until - Date.now();
    // Expired, or the user changed something and this is no longer the attempt
    // that failed. Only a hard lock survives a credential change — MetaApi locks
    // the (login, server) pair, not the password.
    if (left <= 0 || (hit.tier !== 'hard' && hit.credHash !== credHash)) { this._hits.delete(key); return; }
    const minutes = Math.ceil(left / 60000);
    const message = {
      hard: `MetaApi has locked this login + server after repeated rejections. Wait about ${minutes} more minute(s) — trying again now only extends the lock. Meanwhile confirm the login, the MASTER (not investor) password and the exact server name shown in MetaTrader.`,
      sticky: 'Your broker still requires this MT account\'s password to be changed, so this password cannot work no matter how often it is sent — and MetaApi charges for each repeat. Change the MT5 (master) password in your broker\'s portal or in the MetaTrader terminal, then connect with the NEW password. Doing that unblocks this immediately.',
      soft: `These exact credentials were just rejected. Correct the login, password or server and submit again, or wait about ${minutes} more minute(s) — repeat attempts get the account locked by MetaApi for an hour.`,
    }[hit.tier];
    throw new BrokerError(
      ERROR_CODE.RATE_LIMIT,
      message,
      { broker, retryable: false, details: { retryAfterMinutes: minutes, locked: hit.tier === 'hard', tier: hit.tier } },
    );
  },
};

// ── Lazy SDK + client singletons (shared across all MT brokers) ───────────
let _MetaApi = null;
// The MODULE NAMESPACE, kept beside the constructor. `_sdk()` deliberately
// returns `mod.default` — the MetaApi class you call `new` on — so the named
// exports sitting beside it (SynchronizationListener and friends) are NOT
// reachable through it. Streaming needs those, and reading them off the
// constructor silently yields undefined, which is how the stream request came
// back 501 "no SynchronizationListener" on an SDK that has one.
let _sdkModule = null;

function _sdk(broker) {
  if (_MetaApi) return _MetaApi;
  try {
    const mod = require('metaapi.cloud-sdk');
    _sdkModule = mod;
    _MetaApi = mod && (mod.default || mod);
  } catch (err) {
    throw new BrokerError(
      ERROR_CODE.UNSUPPORTED_OPERATION,
      'MetaApi is not installed on this server. Run `npm i metaapi.cloud-sdk`.',
      { broker, cause: err },
    );
  }
  if (!_MetaApi) throw new BrokerError(ERROR_CODE.UNSUPPORTED_OPERATION, 'metaapi.cloud-sdk failed to load.', { broker });
  return _MetaApi;
}

function _requireToken(broker) {
  const t = config.token();
  if (!t) throw new BrokerError(ERROR_CODE.INVALID_TOKEN, 'MetaApi is not configured on this server (METAAPI_TOKEN missing).', { broker });
  return t;
}

let _api = null;
function _apiClient(broker) {
  if (_api) return _api;
  const MetaApi = _sdk(broker);
  const opts = {};
  const region = config.region();
  if (region) opts.region = region;
  _api = new MetaApi(_requireToken(broker), opts);
  return _api;
}

/**
 * MetaApi's own verdict on a command, turned into one of OUR error codes.
 *
 * The SDK rejects a failed trade with a TradeError carrying `stringCode`
 * (TRADE_RETCODE_*) — that string IS the broker's reason, and it is the only
 * place the real cause exists. Without this map every rejection arrived as a
 * bare SDK error, `BrokerError.from` had nothing to match on, and the user was
 * told "Something went wrong while talking to the broker" whether the market
 * was closed, the volume was invalid, or the account was out of money.
 *
 * Order matters: the first pattern that matches wins, so the specific entries
 * sit above the broad ones.
 */
const _TRADE_CODE_MAP = [
  [/MARKET_CLOSED|MARKET_IS_CLOSED/i,                    ERROR_CODE.MARKET_CLOSED],
  [/NO_MONEY|NOT_ENOUGH_MONEY|INSUFFICIENT/i,            ERROR_CODE.MARGIN_ERROR],
  [/INVALID_VOLUME|LIMIT_VOLUME|VOLUME/i,                ERROR_CODE.QUANTITY_ERROR],
  [/INVALID_PRICE|INVALID_STOPS|PRICE_CHANGED|PRICE_OFF|REQUOTE|OFF_QUOTES|NO_QUOTES/i, ERROR_CODE.PRICE_ERROR],
  [/UNKNOWN_SYMBOL|SYMBOL_NOT_FOUND|INVALID_SYMBOL/i,    ERROR_CODE.SYMBOL_NOT_FOUND],
  [/ORDER_NOT_FOUND|POSITION_NOT_FOUND|INVALID_ORDER/i,  ERROR_CODE.ORDER_NOT_FOUND],
  [/TRADE_DISABLED|LONG_ONLY|SHORT_ONLY|CLOSE_ONLY|MARKET_ORDER_DISABLED|PROHIBITED|NOT_ALLOWED/i, ERROR_CODE.BROKER_UNAUTHORIZED],
  [/TOO_MANY_REQUESTS|RATE_LIMIT|THROTTL/i,              ERROR_CODE.RATE_LIMIT],
  [/TIMEOUT|TIMED_OUT/i,                                 ERROR_CODE.TIMEOUT],
  [/NOT_CONNECTED|NO_CONNECTION|NOT_SYNCHRONIZED/i,      ERROR_CODE.BROKER_OFFLINE],
];

/**
 * Coerce anything the SDK throws during a command into a labelled BrokerError.
 *
 * Falls through to BrokerError.from for transport-level failures (it already
 * classifies ETIMEDOUT/ECONNRESET correctly) — and only if that still comes
 * back generic do we relabel, so even an unmapped failure names itself.
 */
// A few MetaApi verdicts are precise about WHAT happened and useless about what
// to do next. "Trade is disabled" is the worst of them: it is returned both when
// the broker has barred the account and when a single symbol is closed to new
// positions, and the remedies have nothing in common. Where we can name the
// next step, we do.
//
// Written for the TRADER, who is the one who sees it. One sentence, naming
// what they can actually do. Operator detail — which env var to set, which
// diagnostic to run — belongs in the logs and the scripts, not in a rejection
// shown to someone placing a trade.
const _GUIDANCE = [
  [/TRADE_DISABLED|TRADE_NOT_ALLOWED/i,
    ' Your broker has disabled trading on this account — contact them to re-enable it.'],
  [/MARKET_CLOSED/i, ' The symbol is outside its trading session at the broker.'],
  [/NO_MONEY|NOT_ENOUGH_MONEY/i, ' Free margin does not cover this order.'],
  [/UNKNOWN_SYMBOL|SYMBOL_NOT_FOUND|not found/i,
    ' Your broker does not offer that symbol on this account.'],
];

function _mapCommandError(broker, err, what) {
  if (err instanceof BrokerError || (err && err.isBrokerError)) return err;
  const reason = _rawReason(err);
  const codeText = [err && err.stringCode, err && err.code, reason].filter(Boolean).join(' ');
  const advice = (_GUIDANCE.find(([re]) => re.test(codeText)) || [])[1] || '';
  for (const [re, code] of _TRADE_CODE_MAP) {
    if (re.test(codeText)) {
      return new BrokerError(code, `${broker} rejected the ${what} — ${_reason(err)}.${advice}`, { broker, cause: err });
    }
  }
  const mapped = BrokerError.from(err, broker);
  if (mapped.code !== ERROR_CODE.INTERNAL_ERROR) return mapped;
  return new BrokerError(
    ERROR_CODE.BROKER_REJECTED,
    `${broker} could not complete the ${what} — ${_reason(err)}.${advice}`,
    { broker, cause: err },
  );
}

/**
 * A protective price (SL/TP), or undefined if there isn't one.
 *
 * The SDK builds its trade payload with `typeof value === 'number'`, so a 0 or a
 * NaN is FORWARDED rather than skipped — and at MT a stop of 0 means "no stop",
 * while NaN serializes to null. Either way the user would be told their stop was
 * accepted while the position carried none. Only a real positive price becomes a
 * stop; everything else is dropped here, at the last point before the SDK, so no
 * caller can set one by accident.
 */
const _stop = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

// accountId → Promise<connection>, shared across every MT broker.
const _connections = new Map();

async function _rpc(broker, accountId) {
  if (!accountId) throw BrokerError.notConnected(broker);
  if (_connections.has(accountId)) {
    try { return await _connections.get(accountId); }
    catch (_) { _connections.delete(accountId); } // a prior attempt failed — retry fresh
  }
  const p = (async () => {
    const api = _apiClient(broker);
    const account = await api.metatraderAccountApi.getAccount(accountId);
    if (account.state !== 'DEPLOYED') { try { await account.deploy(); } catch (_) { /* may already be deploying */ } }
    await account.waitConnected(config.TIMEOUTS.connectSeconds);
    const connection = account.getRPCConnection();
    await connection.connect();
    await connection.waitSynchronized();
    return connection;
  })();
  _connections.set(accountId, p);
  try {
    return await p;
  } catch (err) {
    _connections.delete(accountId);
    throw _mapCommandError(broker, err, 'connection');
  }
}

/**
 * Run one RPC command. Every call below goes through here so no SDK rejection
 * can reach the caller unlabelled.
 */
async function _cmd(broker, accountId, what, fn) {
  const c = await _rpc(broker, accountId);
  try {
    return await fn(c);
  } catch (err) {
    throw _mapCommandError(broker, err, what);
  }
}

class MetaApiClient {
  /** @param {string} broker broker code (for error labels only) */
  constructor(broker) { this.broker = broker || 'METAAPI'; }

  /**
   * The loaded SDK namespace. MetaApiStream needs SynchronizationListener, and
   * the SDK is lazily required so that a server without the package still
   * boots — going through here keeps that the single load point.
   */
  sdk() {
    _sdk(this.broker);   // ensures the lazy require has happened (and its errors)
    return _sdkModule;
  }

  /**
   * A STREAMING connection: MetaApi keeps a synchronized copy of the terminal
   * and pushes changes, instead of us asking for them.
   *
   * Not cached in `_connections` alongside the RPC connections: those are
   * shared by every request for an account, whereas a streaming connection is
   * owned by one MetaApiStream which is responsible for closing it. Sharing it
   * would mean one user's stop() silently blinding another's stream.
   */
  async streamingConnection(accountId) {
    if (!accountId) throw BrokerError.notConnected(this.broker);
    try {
      const api = _apiClient(this.broker);
      const account = await api.metatraderAccountApi.getAccount(accountId);
      if (account.state !== 'DEPLOYED') { try { await account.deploy(); } catch (_) { /* may already be deploying */ } }
      await account.waitConnected(config.TIMEOUTS.connectSeconds);
      return account.getStreamingConnection();
    } catch (err) {
      throw _mapCommandError(this.broker, err, 'streaming connection');
    }
  }

  /**
   * Provision a NEW MT account from the user's login/password/server. MetaApi
   * logs into the broker to verify — a bad password/server fails here. Returns
   * { accountId, name }; the password is NOT returned or stored by us.
   */
  async provision({ login, password, server, name }) {
    const api = _apiClient(this.broker);
    // Held-back attempts never reach MetaApi — forwarding them is what keeps a
    // locked-out (login, server) locked. See the guard above.
    const key = _guard.key(config.platform(), server, login);
    const credHash = _guard.hash(password);
    _guard.check(this.broker, key, credHash);

    let account;
    try {
      account = await api.metatraderAccountApi.createAccount({
        name: name || `${this.broker.toLowerCase()}-${login}`,
        type: 'cloud',
        login: String(login),
        password: String(password),
        server: String(server),
        platform: config.platform(),
        magic: 0,
        // 'regular' by default so a FREE MetaApi account can provision — 'high'
        // reliability requires a funded account ("please top up").
        reliability: config.reliability(),
        ...(config.region() ? { region: config.region() } : {}),
      });
    } catch (err) {
      // createAccount fails on: invalid METAAPI_TOKEN, an unknown server name, or
      // bad params. Surface MetaApi's real reason instead of a generic 500.
      _guard.record(key, credHash, _rawReason(err));
      throw new BrokerError(
        ERROR_CODE.BROKER_REJECTED,
        `MetaApi could not add the account — ${_reason(err)}`,
        { broker: this.broker, cause: err },
      );
    }
    try {
      await account.deploy();
      await account.waitConnected(config.TIMEOUTS.connectSeconds); // proves the MT creds log in
    } catch (err) {
      // Provisioned but can't connect → wrong creds/server. Clean up so we don't
      // leave a dead (billable) account behind. If the cleanup itself fails, say
      // which id leaked: an abandoned account keeps re-validating at MetaApi and
      // refreshes the very lockout the user is then stuck behind, and no amount
      // of waiting clears it until the account is deleted.
      let orphan = null;
      try { await account.remove(); } catch (_) { orphan = account.id; }
      _guard.record(key, credHash, _rawReason(err));
      throw new BrokerError(
        ERROR_CODE.INVALID_TOKEN,
        `Could not log in to MT — check login, password and the exact server name. (${err.message})`
        + (orphan ? ` Also delete leftover MetaApi account ${orphan} from your MetaApi dashboard — we could not remove it, and it will keep this login locked.` : ''),
        { broker: this.broker },
      );
    }
    _guard.clear(key); // these credentials work — drop any cooldown they earned
    return { accountId: account.id, name: account.name };
  }

  // Every command goes through _cmd so an SDK rejection carries the broker's
  // own reason instead of surfacing as a generic internal error.
  ping(accountId) { return _cmd(this.broker, accountId, 'account check', (c) => c.getAccountInformation()); }
  accountInformation(accountId) { return _cmd(this.broker, accountId, 'funds lookup', (c) => c.getAccountInformation()); }
  positions(accountId) { return _cmd(this.broker, accountId, 'positions lookup', (c) => c.getPositions()); }
  orders(accountId) { return _cmd(this.broker, accountId, 'orders lookup', (c) => c.getOrders()); }

  historyDeals(accountId, start, end) {
    return _cmd(this.broker, accountId, 'history lookup', async (c) => {
      const res = await c.getDealsByTimeRange(start, end);
      // SDK returns { deals, synchronizing } on some versions, a bare array on others.
      return res && Array.isArray(res.deals) ? res.deals : (Array.isArray(res) ? res : []);
    });
  }

  symbolPrice(accountId, symbol) { return _cmd(this.broker, accountId, `quote for ${symbol}`, (c) => c.getSymbolPrice(symbol)); }
  symbolSpecification(accountId, symbol) { return _cmd(this.broker, accountId, `specification for ${symbol}`, (c) => c.getSymbolSpecification(symbol)); }
  // Each signature below is MetaApi's own with accountId prepended, so "which
  // argument is the stop loss?" is answered by reading the SDK docs against this
  // line. The positions are NOT the same for market and pending orders — a
  // pending order takes openPrice at 3, pushing sl/tp to 4 and 5.
  createMarketBuyOrder(accountId, symbol, volume, sl, tp, opts) { return _cmd(this.broker, accountId, `BUY ${volume} ${symbol}`, (c) => c.createMarketBuyOrder(symbol, volume, _stop(sl), _stop(tp), opts)); }
  createMarketSellOrder(accountId, symbol, volume, sl, tp, opts) { return _cmd(this.broker, accountId, `SELL ${volume} ${symbol}`, (c) => c.createMarketSellOrder(symbol, volume, _stop(sl), _stop(tp), opts)); }
  createLimitBuyOrder(accountId, symbol, volume, price, sl, tp, opts) { return _cmd(this.broker, accountId, `BUY LIMIT ${volume} ${symbol}`, (c) => c.createLimitBuyOrder(symbol, volume, price, _stop(sl), _stop(tp), opts)); }
  createLimitSellOrder(accountId, symbol, volume, price, sl, tp, opts) { return _cmd(this.broker, accountId, `SELL LIMIT ${volume} ${symbol}`, (c) => c.createLimitSellOrder(symbol, volume, price, _stop(sl), _stop(tp), opts)); }
  modifyPosition(accountId, positionId, sl, tp) { return _cmd(this.broker, accountId, 'SL/TP change', (c) => c.modifyPosition(positionId, _stop(sl), _stop(tp))); }
  closePosition(accountId, positionId, opts) { return _cmd(this.broker, accountId, 'position close', (c) => c.closePosition(positionId, opts)); }
  closePositionPartially(accountId, positionId, volume, opts) { return _cmd(this.broker, accountId, 'partial position close', (c) => c.closePositionPartially(positionId, volume, opts)); }
  cancelOrder(accountId, orderId) { return _cmd(this.broker, accountId, 'order cancel', (c) => c.cancelOrder(orderId)); }
}

module.exports = {
  MetaApiClient,
  _resetConnections: () => _connections.clear(),
  _provisionGuard: _guard, // internal — exposed so tests can drive the lockout
  _mapCommandError,        // internal — exposed so tests can assert the code map
};
