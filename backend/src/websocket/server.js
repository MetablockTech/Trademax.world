const WebSocket = require('ws');
const { verifyAccessToken } = require('../utils/jwt');

/**
 * Lightweight WebSocket server.
 *
 * Public channels (no auth required):
 *   - ticker:<symbol>
 *   - orderbook:<symbol>
 *   - trades:<symbol>
 *   - candles:<symbol>:<timeframe>
 *
 * Private channels (require token in connection query: ?token=...):
 *   - user:orders
 *   - user:positions
 *   - user:wallet
 *   - user:notifications
 *   - admin:exposure  (admins only)
 *
 * Client message format:
 *   { action: 'subscribe' | 'unsubscribe', channel: 'orderbook:BTCUSD' }
 */
class WSBroadcaster {
  constructor() {
    this.wss = null;
    // channel -> Set<ws>
    this.subscriptions = new Map();
    this.heartbeatInterval = null;
    // userId(string) -> Set<ws> — presence tracking (additive; used by chat).
    this.userSockets = new Map();
    // presence subscribers: fn(userId, online:boolean)
    this.presenceHandlers = [];
    // ── Tick coalescing (throttle) ───────────────────────────────────
    // High-frequency, latest-value-only channels (ticker / orderbook /
    // candles) are buffered and flushed at most once per WS_TICK_FLUSH_MS,
    // sending only the LATEST value per channel. This caps each client's
    // message rate under heavy tick volume × many users — the main WS
    // broadcast bottleneck — without losing the current price.
    this._coalesce = new Map();
    this._flushTimer = null;
    this._flushMs = Number(process.env.WS_TICK_FLUSH_MS) || 150;
  }

  attach(server) {
    this.wss = new WebSocket.Server({
      server,
      path: '/ws',
      // Enable per-message deflate compression — saves ~70% bandwidth
      // for repetitive JSON messages (price ticks, order updates).
      // CPU overhead is negligible compared to network savings.
      perMessageDeflate: {
        threshold: 1024, // only compress messages >= 1KB
        clientNoContextTakeover: true,
        serverNoContextTakeover: true,
        concurrencyLimit: 10,
      },
      // Memory protection — drop messages too large to broadcast
      maxPayload: 1 * 1024 * 1024, // 1MB
    });

    // Start the coalesced-broadcast flush loop for high-frequency channels.
    if (!this._flushTimer) {
      this._flushTimer = setInterval(() => this._flush(), this._flushMs);
      if (this._flushTimer.unref) this._flushTimer.unref();
    }

    this.wss.on('error', (err) => {
      console.error('[WS] WebSocket server error', err);
      if (err && err.code === 'EADDRINUSE') {
        console.error(`WebSocket listen failed: port ${process.env.PORT || 5080} is already in use.`);
      }
    });

    this.wss.on('connection', (ws, req) => {
      ws.subscriptions = new Set();
      ws.userId = null;
      ws.role = null;
      ws.isAlive = true;
      // The white-label broker whose site this socket was opened on (null for
      // the platform): its order book and trade tape are that broker's own.
      const tenantService = require('../services/tenantService');
      ws.siteBroker = tenantService.resolveByHost(req.headers.host || '')
        .then((t) => (t && !t.isDefault ? t.id : null))
        .catch(() => {
          // Unplaceable while brokers are isolated: close (the client
          // reconnects) rather than serve this site the platform's book.
          if (tenantService.isEnforcing()) { try { ws.close(1013, 'Try again'); } catch (_) { /* gone */ } }
          return null;
        });

      // Try to read token from URL query for private channels.
      // Differentiate auth_error (token expired/invalid) from anonymous so
      // the client can refresh its access token and reconnect cleanly,
      // rather than guessing why a `user:` subscribe later got rejected.
      let authError = null;
      try {
        const url = new URL(req.url, 'http://localhost');
        const token = url.searchParams.get('token');
        if (token) {
          try {
            const payload = verifyAccessToken(token);
            ws.userId = payload.sub;
            ws.role = payload.role;
          } catch (verr) {
            authError = /expired/i.test(verr.message || '') ? 'expired' : 'invalid';
          }
        }
      } catch (e) {
        // malformed URL — anonymous
      }

      // Presence: track this socket against its user. Fire the "online"
      // hook only when it's the user's FIRST live socket.
      if (ws.userId) {
        const uid = String(ws.userId);
        let set = this.userSockets.get(uid);
        if (!set) { set = new Set(); this.userSockets.set(uid, set); this._emitPresence(uid, true); }
        set.add(ws);
      }

      ws.on('pong', () => {
        ws.isAlive = true;
      });

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString());
          this._handleClientMessage(ws, msg);
        } catch (e) {
          ws.send(JSON.stringify({ type: 'error', message: 'Invalid JSON' }));
        }
      });

      ws.on('close', () => {
        for (const ch of ws.subscriptions) {
          const set = this.subscriptions.get(ch);
          if (set) {
            set.delete(ws);
            if (!set.size) this.subscriptions.delete(ch);
          }
        }
        // Presence: drop this socket; fire "offline" when the user's LAST
        // socket goes away.
        if (ws.userId) {
          const uid = String(ws.userId);
          const set = this.userSockets.get(uid);
          if (set) {
            set.delete(ws);
            if (!set.size) { this.userSockets.delete(uid); this._emitPresence(uid, false); }
          }
        }
      });

      if (authError) {
        ws.send(JSON.stringify({ type: 'auth_error', reason: authError }));
      }
      ws.send(JSON.stringify({ type: 'connected', authenticated: !!ws.userId }));
    });

    // Heartbeat: ping every 30s; if a client misses two consecutive pongs we
    // terminate it. Without this, idle/NAT-dropped sockets pile up in the
    // subscriptions Map indefinitely (memory leak).
    this.heartbeatInterval = setInterval(() => {
      if (!this.wss) return;
      this.wss.clients.forEach((ws) => {
        if (ws.isAlive === false) {
          try { ws.terminate(); } catch (_) { /* ignore */ }
          return;
        }
        ws.isAlive = false;
        try { ws.ping(); } catch (_) { /* ignore */ }
      });
    }, 30000);

    this.wss.on('close', () => {
      if (this.heartbeatInterval) clearInterval(this.heartbeatInterval);
    });

    console.log('[WS] WebSocket server attached at /ws');
  }

  _handleClientMessage(ws, msg) {
    const { action, channel } = msg;

    // A ping carries no channel, and must be answered before the guard below.
    // The protocol-level ws.ping() in the heartbeat proves the SOCKET is alive,
    // which a half-open mobile link can fake for minutes; an app-level ping
    // proves the server is still reading and dispatching. Without this case the
    // mobile client's every heartbeat came back "channel required" — it kept
    // working only because an error reply is still inbound traffic, so the
    // client's silence timer reset on it.
    if (action === 'ping') {
      return ws.send(JSON.stringify({ type: 'pong', ts: msg.ts ?? Date.now() }));
    }

    if (!channel || typeof channel !== 'string') {
      return ws.send(JSON.stringify({ type: 'error', message: 'channel required' }));
    }

    // Auth check for private channels
    if (channel.startsWith('user:') && !ws.userId) {
      return ws.send(JSON.stringify({ type: 'error', message: 'Authentication required for private channel' }));
    }
    if (channel.startsWith('admin:') && !['ADMIN', 'SUPER_ADMIN', 'BROKER_ADMIN'].includes(ws.role)) {
      return ws.send(JSON.stringify({ type: 'error', message: 'Admin only' }));
    }

    // Desk-issued credentials (User.mustChangePassword): like the REST API
    // (middleware/auth.js), a client's private feeds stay closed until the
    // client has set a new password. Only clients (role USER) are ever issued
    // such credentials, so staff feeds skip the lookup. Looked up once per
    // socket; the app opens a new socket after the change.
    if (action === 'subscribe' && channel.startsWith('user:') && ws.role === 'USER' && ws.passwordGate !== false) {
      if (!ws.passwordGateCheck) {
        const User = require('../models/User');
        ws.passwordGateCheck = User.findById(ws.userId).select('mustChangePassword')
          .setOptions({ tenant: false }).lean()
          .then((u) => { ws.passwordGate = !!(u && u.mustChangePassword === true); return ws.passwordGate; })
          .catch(() => { ws.passwordGateCheck = null; return true; });
      }
      return ws.passwordGateCheck.then((gated) => {
        if (gated) {
          return ws.send(JSON.stringify({ type: 'error', code: 'PASSWORD_CHANGE_REQUIRED', message: 'Set a new password to continue.', channel }));
        }
        return this._handleClientMessage(ws, msg);
      });
    }

    // Admin feeds are per broker: a broker's admins hear their broker's
    // events only (`admin:chat@<tenantId>`), the platform's admins — the
    // SUPER_ADMIN too (no tenantId, so DEFAULT) — the platform's, on the
    // plain channel. Messages always carry the plain name, so clients need no
    // change. See publishAdmin.
    if (channel.startsWith('admin:')) {
      const tenantService = require('../services/tenantService');
      const tenantOf = ws.tenantId ? Promise.resolve(ws.tenantId) : tenantService.tenantIdForUser(ws.userId);
      return tenantOf
        .then(async (t) => { ws.tenantId = t; this._applySubscription(ws, action, channel, await this._adminKey(channel, t)); })
        .catch(() => ws.send(JSON.stringify({ type: 'error', message: 'Subscription failed' })));
    }

    // A broker's own book and tape (see broadcastOrderBook / broadcastTrade):
    // on its site, `orderbook:X` means `orderbook:X@<broker>`.
    if (this._isBrokerScoped(channel)) {
      return ws.siteBroker
        .then((b) => this._applySubscription(ws, action, channel, b ? `${channel}@${b}` : channel))
        .catch(() => ws.send(JSON.stringify({ type: 'error', message: 'Subscription failed' })));
    }

    const userScopedChannel = channel.startsWith('user:') ? `${channel}:${ws.userId}` : channel;
    return this._applySubscription(ws, action, channel, userScopedChannel);
  }

  _applySubscription(ws, action, channel, userScopedChannel) {
    if (action === 'subscribe') {
      if (!this.subscriptions.has(userScopedChannel)) this.subscriptions.set(userScopedChannel, new Set());
      this.subscriptions.get(userScopedChannel).add(ws);
      ws.subscriptions.add(userScopedChannel);
      ws.send(JSON.stringify({ type: 'subscribed', channel }));
    } else if (action === 'unsubscribe') {
      const set = this.subscriptions.get(userScopedChannel);
      if (set) {
        set.delete(ws);
        if (!set.size) this.subscriptions.delete(userScopedChannel);
      }
      ws.subscriptions.delete(userScopedChannel);
      ws.send(JSON.stringify({ type: 'unsubscribed', channel }));
    } else {
      ws.send(JSON.stringify({ type: 'error', message: 'Unknown action' }));
    }
  }

  // ticker / orderbook / candles are coalesced (latest value, flushed every
  // _flushMs). Everything else (trades tape, user/order/wallet events) sends
  // immediately — those are low-frequency and must not drop intermediate events.
  _isCoalesced(channel) {
    return channel.startsWith('ticker:') || channel.startsWith('orderbook:') || channel.startsWith('candles:');
  }

  publish(channel, data) {
    if (this._isCoalesced(channel)) { this._coalesce.set(channel, data); return; }
    this._send(channel, data);
  }

  /**
   * Market data every site shares — the external feed's depth and tape: the
   * plain channel, and every broker's `<channel>@<tenantId>` copy. On a
   * broker's site an orderbook:X / trades:X subscription is that broker's
   * (its own book, its own tape — _isBrokerScoped), and without this it would
   * never hear the shared feed.
   */
  publishShared(channel, data) {
    this.publish(channel, data);
    const prefix = `${channel}@`;
    for (const key of this.subscriptions.keys()) {
      if (key.startsWith(prefix)) this.publish(key, data);
    }
  }

  /**
   * An admin-feed event that belongs to one broker: to that broker's admins
   * only (see _adminKey), labelled with the plain channel. Without a tenantId
   * (a record from before tenancy) the owner's broker is looked up — and with
   * no owner either it is the platform's.
   */
  publishAdmin(channel, data, tenantId, ownerUserId = null) {
    const tenantOf = tenantId
      ? Promise.resolve(String(tenantId))
      : require('../services/tenantService').tenantIdForUser(ownerUserId);
    tenantOf
      .then((t) => this._adminKey(channel, t))
      .then((key) => this._send(key, data, channel))
      .catch(() => {});
  }

  /**
   * Whose admin feed: a white-label's on `<channel>@<tenantId>`, the
   * platform's (DEFAULT, or no tenant at all — a database from before the
   * backfill) on the plain channel, as the order book keeps the bare symbol.
   */
  async _adminKey(channel, tenantId) {
    const t = tenantId ? String(tenantId) : null;
    if (!t) return channel;
    const def = await require('../services/tenantService').defaultTenant();
    return def && def.id === t ? channel : `${channel}@${t}`;
  }

  /** Channels that are one broker's own: its order book and its trade tape. */
  _isBrokerScoped(channel) {
    return channel.startsWith('orderbook:') || channel.startsWith('trades:');
  }

  // A scoped channel (`<channel>@<tenantId>`) is delivered under its plain
  // name, so clients never see the suffix.
  _send(channel, data, label = channel.includes('@') ? channel.slice(0, channel.lastIndexOf('@')) : channel) {
    const set = this.subscriptions.get(channel);
    if (!set || set.size === 0) return;
    const msg = JSON.stringify({ type: 'event', channel: label, data });
    for (const ws of set) {
      if (ws.readyState === WebSocket.OPEN) ws.send(msg);
    }
  }

  // Flush all coalesced channels — at most once per _flushMs (the throttle).
  _flush() {
    if (!this._coalesce.size) return;
    const batch = this._coalesce;
    this._coalesce = new Map();
    for (const [channel, data] of batch) this._send(channel, data);
  }

  // Convenience methods used by matching engine
  // `broker`: the white-label broker the trade / book belongs to (null for
  // the platform). Its tape and book go to its own site's subscribers only —
  // another broker must not see its clients' flow. The ticker stays shared.
  broadcastTrade(trade, broker = null) {
    this.publish(broker ? `trades:${trade.symbol}@${broker}` : `trades:${trade.symbol}`, trade);
    this.publish(`ticker:${trade.symbol}`, { lastPrice: trade.price, ts: trade.ts });
  }

  broadcastOrderBook(symbol, snapshot, broker = null) {
    this.publish(broker ? `orderbook:${symbol}@${broker}` : `orderbook:${symbol}`, snapshot);
  }

  broadcastCandle(symbol, timeframe, candle) {
    this.publish(`candles:${symbol}:${timeframe}`, candle);
  }

  notifyUser(userId, channel, data) {
    this.publish(`user:${channel}:${userId}`, data);
  }

  // ── Presence (additive — used by the helpdesk chat) ─────────────────
  // True when the user has at least one live socket.
  isOnline(userId) {
    const set = this.userSockets.get(String(userId));
    return !!set && set.size > 0;
  }

  // Register a presence listener: fn(userId, online). Chat uses this to
  // push an online/offline event to the conversation counterpart.
  onPresence(fn) {
    if (typeof fn === 'function') this.presenceHandlers.push(fn);
  }

  _emitPresence(userId, online) {
    for (const fn of this.presenceHandlers) {
      try { fn(userId, online); } catch (_) { /* never let a handler break the socket loop */ }
    }
  }

  // Called by server.js during graceful shutdown — politely close every
  // client socket so the frontend reconnect logic kicks in cleanly
  // instead of seeing TCP resets.
  close() {
    if (this._flushTimer) { clearInterval(this._flushTimer); this._flushTimer = null; }
    if (!this.wss) return;
    try {
      this.wss.clients.forEach((ws) => {
        try { ws.close(1001, 'Server shutting down'); } catch (_) {}
      });
      this.wss.close();
    } catch (_) { /* nothing to do — we're going down */ }
  }
}

module.exports = new WSBroadcaster();
