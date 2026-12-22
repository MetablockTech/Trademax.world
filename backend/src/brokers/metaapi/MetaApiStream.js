/**
 * MetaApiStream — live MT4/MT5 terminal state, pushed instead of polled.
 *
 * Until now the MetaApi adapter was RPC-only: every position, every P&L figure
 * and every fill was something we had to go and ask for. That is why the
 * Portfolio screen polled, and why its P&L moved in steps while MT5 on the
 * user's phone moved on every tick.
 *
 * MetaApi will push all of it. `account.getStreamingConnection()` keeps a
 * synchronized copy of the terminal and calls a SynchronizationListener as
 * things change. This class owns that connection and turns those callbacks
 * into our normalized shapes.
 *
 * Two things it deliberately does NOT do:
 *
 *   - It does not publish every callback. `onPositionUpdated` fires per
 *     position per tick; forwarding each one would replace an 8-second poll
 *     with a firehose that the browser then has to re-render. Updates are
 *     coalesced into one emit per FLUSH_MS, carrying the full current state.
 *
 *   - It does not become the source of truth. The poll stays as the backstop:
 *     a stream that silently dies must degrade to "slightly stale", never to
 *     "wrong". Everything here is a faster path to the same numbers the REST
 *     calls return, built from the same mappers.
 */
const config = require('./config');
const makeMappers = require('./mappers');
const { BrokerError, ERROR_CODE } = require('../base/BrokerError');

// How often coalesced state reaches the rest of the system. 500ms is four to
// six times faster than the poll it replaces and still bounded: a symbol
// ticking 50 times a second costs the same as one ticking twice.
const FLUSH_MS = Number(process.env.METAAPI_STREAM_FLUSH_MS) || 500;

class MetaApiStream {
  /**
   * @param {object} p
   * @param {string} p.broker      broker code, for error labels
   * @param {string} p.accountId   MetaApi account id
   * @param {object} p.client      MetaApiClient instance
   * @param {object} p.handlers    { onOrder, onPositions, onFunds, onStateChange, onAuthFailure }
   */
  constructor({ broker, accountId, client, handlers = {} }) {
    this.broker = broker;
    this.accountId = accountId;
    this._client = client;
    this._h = handlers;
    this._m = makeMappers(config.suffixFor(broker));
    this._connection = null;
    this._listener = null;
    this._flushTimer = null;
    this._dirty = { positions: false, funds: false };
    this._state = 'IDLE';
    this._startedAt = null;
    this._lastFlushAt = null;
  }

  async start() {
    const { SynchronizationListener } = this._client.sdk();
    if (!SynchronizationListener) {
      throw new BrokerError(ERROR_CODE.UNSUPPORTED_OPERATION,
        'This metaapi.cloud-sdk build has no SynchronizationListener — streaming is unavailable.',
        { broker: this.broker });
    }

    const stream = this;
    // The listener is built here rather than at module scope because
    // SynchronizationListener only exists once the SDK has been lazily loaded,
    // and the SDK must stay optional (see MetaApiClient#_sdk).
    class Listener extends SynchronizationListener {
      async onConnected() { stream._setState('CONNECTED'); }
      async onDisconnected() { stream._setState('DISCONNECTED'); }
      async onSynchronizationStarted() { stream._setState('SYNCING'); }

      async onPositionsSynchronized() { stream._setState('LIVE'); stream._mark('positions'); }
      async onPositionsReplaced() { stream._mark('positions'); }
      async onPositionsUpdated() { stream._mark('positions'); }
      async onPositionUpdated() { stream._mark('positions'); }
      async onPositionRemoved() { stream._mark('positions'); }

      // Equity and margin move with every tick on an open position, which is
      // exactly the "Used margin / Available cash" the Portfolio card shows.
      async onAccountInformationUpdated() { stream._mark('funds'); }

      // Order lifecycle. A pending order completing is the fill event the
      // order book has been waiting for a poll to discover.
      async onPendingOrderUpdated(instanceIndex, order) { stream._emitOrder(order); }
      async onPendingOrderCompleted(instanceIndex, orderId) { stream._mark('positions'); void orderId; }
      async onHistoryOrderAdded(instanceIndex, order) { stream._emitOrder(order); }

      async onStreamClosed() { stream._setState('CLOSED'); }
    }

    this._connection = await this._client.streamingConnection(this.accountId);
    this._listener = new Listener();
    this._connection.addSynchronizationListener(this._listener);
    await this._connection.connect();
    // Bounded: a terminal that never synchronizes must fail the start() call
    // rather than leave a half-live stream that the manager believes is running.
    await this._connection.waitSynchronized({ timeoutInSeconds: config.TIMEOUTS.connectSeconds });

    this._startedAt = Date.now();
    this._setState('LIVE');
    // Publish the state we already hold, so a subscriber does not wait for the
    // market to move before seeing anything.
    this._mark('positions');
    this._mark('funds');
    return this;
  }

  async stop() {
    if (this._flushTimer) { clearTimeout(this._flushTimer); this._flushTimer = null; }
    try {
      if (this._connection && this._listener) this._connection.removeSynchronizationListener(this._listener);
    } catch (_) { /* already gone */ }
    try {
      if (this._connection) await this._connection.close();
    } catch (_) { /* closing a dead connection is not an error */ }
    this._connection = null;
    this._listener = null;
    this._setState('STOPPED');
  }

  health() {
    return {
      state: this._state,
      connected: this._state === 'LIVE',
      startedAt: this._startedAt,
      lastFlushAt: this._lastFlushAt,
      flushMs: FLUSH_MS,
    };
  }

  // ── internals ────────────────────────────────────────────────────────────
  _setState(state) {
    if (this._state === state) return;
    this._state = state;
    if (this._h.onStateChange) {
      try { this._h.onStateChange({ broker: this.broker, state }); } catch (_) { /* never let a hook break the stream */ }
    }
  }

  /** Note that something changed; the timer decides when anyone hears about it. */
  _mark(what) {
    this._dirty[what] = true;
    if (this._flushTimer) return;
    this._flushTimer = setTimeout(() => {
      this._flushTimer = null;
      this._flush();
    }, FLUSH_MS);
  }

  _flush() {
    const conn = this._connection;
    if (!conn) return;
    const dirty = this._dirty;
    this._dirty = { positions: false, funds: false };
    this._lastFlushAt = Date.now();

    if (dirty.positions && this._h.onPositions) {
      try {
        // terminalState holds the synchronized copy — no network call here.
        const rows = (conn.terminalState.positions || []).map((p) => this._m.toPosition(p)).filter(Boolean);
        this._h.onPositions(rows);
      } catch (err) { this._fail('positions', err); }
    }
    if (dirty.funds && this._h.onFunds) {
      try {
        const info = conn.terminalState.accountInformation;
        if (info) this._h.onFunds(this._m.toFunds(info));
      } catch (err) { this._fail('funds', err); }
    }
  }

  _emitOrder(order) {
    if (!order || !this._h.onOrder) return;
    try {
      const row = this._m.toOrder(order);
      if (row) this._h.onOrder(row);
    } catch (err) { this._fail('order', err); }
  }

  _fail(what, err) {
    // A mapping error must not kill the stream — the poll still covers this
    // data, and one bad payload should cost one update, not the connection.
    if (this._h.onStateChange) {
      try { this._h.onStateChange({ broker: this.broker, state: this._state, warning: `${what}: ${err.message}` }); } catch (_) { /* ignore */ }
    }
  }
}

module.exports = { MetaApiStream, FLUSH_MS };
