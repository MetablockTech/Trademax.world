/**
 * Finnhub WebSocket Feed Adapter
 *
 * Real-time forex/crypto/stock prices via Finnhub WS.
 * FREE tier: 30 symbols, sub-second updates, Indian users allowed.
 *
 * Setup:
 *   1. Sign up free: https://finnhub.io/
 *   2. Get API key from dashboard
 *   3. Set FINNHUB_API_KEY in .env
 *
 * For each instrument:
 *   externalProvider: 'FINNHUB'
 *   externalFeedSymbol:
 *     'OANDA:EUR_USD' (forex via OANDA aggregator)
 *     'BINANCE:BTCUSDT' (crypto)
 *     'AAPL' (stocks)
 */

const WebSocket = require('ws');
const Instrument = require('../models/Instrument');
const { updateCandlesForTrade } = require('./candleService');

/**
 * ── RECONNECT POLICY, AND WHY IT IS NOT A FIXED DELAY ─────────────────
 * This reconnected every 5 seconds, unconditionally, forever. Against a
 * provider answering 429 that is self-defeating: a rate limit means "ask less
 * often", and asking again in five seconds is how you stay rate-limited. The
 * logs showed the result — hours of
 *
 *     WS error: Unexpected server response: 429
 *     Connecting (12 symbols)... / WS closed — reconnecting in 5s
 *
 * with FINNHUB flapping HEALTHY↔DOWN the whole time, which kept failing the
 * forex feed over to a 30-SECOND poller. The trade guard allows 5s, so while
 * that was the active provider no forex order could be placed at all.
 *
 * The subtler half: the socket really did OPEN each time and then die seconds
 * later, and a delay reset on `open` treats that as a recovery. It is not one.
 * A connection has to STAY UP to count, or the backoff never grows and the
 * storm runs forever — which is exactly what happened here.
 * ──────────────────────────────────────────────────────────────────────
 */
const RECONNECT_BASE_MS = 5000;
const RECONNECT_MAX_MS = Number(process.env.FINNHUB_MAX_BACKOFF_MS) || 5 * 60 * 1000;
// A 429 is the provider naming its own remedy, so it gets a floor of its own
// rather than starting again from five seconds.
const RATE_LIMIT_FLOOR_MS = Number(process.env.FINNHUB_RATE_LIMIT_BACKOFF_MS) || 60 * 1000;
// How long a connection must last before it counts as a recovery.
const MIN_STABLE_MS = Number(process.env.FINNHUB_MIN_STABLE_MS) || 30 * 1000;
const PING_INTERVAL_MS = 30 * 1000;

let ws = null;
let broadcaster = null;
let reconnectTimer = null;
let _lastErrLog = 0; // throttle repetitive WS error logs (e.g. 429 rate-limit floods)
let pingTimer = null;
let symbolMap = new Map();
let active = false;
let attempt = 0;        // consecutive FAILED attempts — drives the backoff
let openedAt = null;    // when the current socket opened, to judge stability
let rateLimited = false; // the provider said 429 since the last stable connect

/**
 * How long to wait before the next attempt.
 *
 * Exponential, capped, with jitter over the top half so that a restart does
 * not put every instance back in lockstep — and never below the rate-limit
 * floor once the provider has asked us to slow down.
 */
const _nextDelayMs = () => {
  const exp = Math.min(RECONNECT_BASE_MS * 2 ** attempt, RECONNECT_MAX_MS);
  const base = Math.max(exp, rateLimited ? RATE_LIMIT_FLOOR_MS : 0);
  return Math.round(base / 2 + Math.random() * (base / 2));
};

const setBroadcaster = (b) => { broadcaster = b; };

const _refreshSymbolMap = async () => {
  const instruments = await Instrument.find({
    externalProvider: 'FINNHUB',
    externalFeedSymbol: { $exists: true, $ne: null },
    isActive: true, marketDataEnabled: { $ne: false },
  }).select('_id symbol externalFeedSymbol pricePrecision').lean();

  symbolMap.clear();
  for (const inst of instruments) {
    symbolMap.set(inst.externalFeedSymbol, {
      _id: inst._id,
      symbol: inst.symbol,
      precision: inst.pricePrecision || 5,
    });
  }
  return Array.from(symbolMap.keys());
};

const _handleMessage = async (rawData) => {
  let msg;
  try { msg = JSON.parse(rawData.toString()); }
  catch (e) { return; }

  if (msg.type === 'ping') {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'pong' }));
    return;
  }
  if (msg.type !== 'trade' || !Array.isArray(msg.data)) return;

  const latest = new Map();
  for (const t of msg.data) {
    if (t.s && t.p) latest.set(t.s, t);
  }

  for (const [finnhubSymbol, trade] of latest) {
    const mapping = symbolMap.get(finnhubSymbol);
    if (!mapping) continue;

    try { require('./feedOrchestrator').recordTick('FINNHUB'); } catch (_) {}

    const formattedPrice = Number(trade.p).toFixed(mapping.precision);

    await require('./priceTick.service').applyTick({ _id: mapping._id }, formattedPrice);

    try {
      await updateCandlesForTrade({
        symbol: mapping.symbol,
        price: formattedPrice,
        quantity: '0',
        ts: trade.t || Date.now(),
      });
    } catch (e) { /* ignore */ }

    if (broadcaster) {
      broadcaster.publish(`ticker:${mapping.symbol}`, {
        lastPrice: formattedPrice,
        ts: trade.t || Date.now(),
        source: 'FINNHUB',
      });
    }
  }
};

const _connect = async () => {
  const apiKey = process.env.FINNHUB_API_KEY;
  if (!apiKey) return;

  const symbols = await _refreshSymbolMap();
  if (symbols.length === 0) {
    console.log('[Finnhub] No instruments configured for FINNHUB — sleeping 30s');
    // Clear any prior pending reconnect first to avoid a leaked timer when
    // start()/stop()/start() interleaves with the empty-symbol path.
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => { reconnectTimer = null; _connect(); }, 30000);
    return;
  }

  const url = `wss://ws.finnhub.io?token=${apiKey}`;
  console.log(`[Finnhub] Connecting (${symbols.length} symbols)...`);

  ws = new WebSocket(url);

  ws.on('open', () => {
    console.log('[Finnhub] ✓ Connected — streaming real-time prices');
    active = true;
    // Noted, not trusted. Whether this counts as a recovery is decided on
    // close, by how long it lasted — see the policy note at the top.
    openedAt = Date.now();
    try { require('./feedOrchestrator').recordConnection('FINNHUB', true); } catch (_) {}
    for (const sym of symbols) {
      ws.send(JSON.stringify({ type: 'subscribe', symbol: sym }));
    }
    if (pingTimer) clearInterval(pingTimer);
    pingTimer = setInterval(() => {
      if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ping' }));
    }, PING_INTERVAL_MS);
  });

  ws.on('message', _handleMessage);

  ws.on('error', (err) => {
    // Throttle — Finnhub 429 (rate-limit) can fire repeatedly and flood the log.
    const now = Date.now();
    if (now - _lastErrLog > 60000) {
      _lastErrLog = now;
      const hint = /429/.test(err.message || '') ? ' (provider rate-limit; further errors muted 60s)' : '';
      console.error('[Finnhub] WS error:', err.message, hint);
    }
    // Recorded even when the LOG is muted: the throttle exists to keep the log
    // readable, and muting the backoff along with it is how the storm was able
    // to run unseen.
    if (/429/.test(err.message || '')) rateLimited = true;
    try { require('./feedOrchestrator').recordError('FINNHUB', err); } catch (_) {}
  });

  ws.on('close', () => {
    active = false;
    if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }

    // A socket that opened and died seconds later is a FAILED attempt, not a
    // recovery. Counting it as one is what kept this pinned at five seconds.
    const livedMs = openedAt ? Date.now() - openedAt : 0;
    if (livedMs >= MIN_STABLE_MS) {
      attempt = 0;
      rateLimited = false;
    } else {
      attempt += 1;
    }
    openedAt = null;

    const delay = _nextDelayMs();
    console.log(
      `[Finnhub] WS closed after ${(livedMs / 1000).toFixed(1)}s — `
      + `reconnecting in ${(delay / 1000).toFixed(0)}s (attempt ${attempt}`
      + `${rateLimited ? ', rate-limited' : ''})`,
    );

    try { require('./feedOrchestrator').recordConnection('FINNHUB', false); } catch (_) {}
    if (!reconnectTimer) {
      reconnectTimer = setTimeout(() => { reconnectTimer = null; _connect(); }, delay);
    }
  });
};

const start = () => {
  if (!process.env.FINNHUB_API_KEY) {
    console.log('[Finnhub] No FINNHUB_API_KEY — disabled. Sign up free: https://finnhub.io/');
    return;
  }
  _connect().catch((e) => console.error('[Finnhub] start error:', e.message));
};

const stop = () => {
  if (ws) ws.close();
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
  active = false;
  // A deliberate stop is not a failure, so a restart begins at the base delay
  // rather than inheriting minutes of backoff from whatever went wrong before.
  attempt = 0;
  openedAt = null;
  rateLimited = false;
};

module.exports = { start, stop, setBroadcaster, isActive: () => active };
