/**
 * alertEngine — runs every active alert, every worker tick.
 *
 *   1. Expire alerts past their expiresAt.
 *   2. Read each symbol's live price once, and each (symbol, interval)'s
 *      candles once, for the alerts that need bars at all.
 *   3. utils/alertEval decides; the per-alert state it needs between ticks
 *      (the previous values a crossing compares with) lives in memory here.
 *   4. On fire: update the alert, then deliver on its channels —
 *        app    a bell notification (persisted) + a mobile push
 *        toast  an on-screen popup in the open app (user:alerts WS)
 *        email
 *      Every change also goes out on user:alerts so open screens refresh.
 *
 * Memory state is lost on restart. That costs at most one tick: a crossing
 * re-learns its previous value without firing, and per-bar triggers persist
 * lastFiredBarTime so a restart cannot fire the same bar twice.
 */
const PriceAlert = require('../models/PriceAlert');
const Instrument = require('../models/Instrument');
const broadcaster = require('../websocket/server');
const { getCandles } = require('./candleService');
const spec = require('../utils/alertSpec');
const evalr = require('../utils/alertEval');

const MAX_ALERTS_PER_TICK = Number(process.env.ALERTS_MAX_PER_TICK) || 5000;

/** alertId → evaluation state (see alertEval.evaluate). */
const memState = new Map();

const forget = (alertId) => memState.delete(String(alertId));

const emit = (userId, payload) => {
  try { broadcaster.notifyUser(String(userId), 'alerts', payload); } catch (_) { /* never break the sweep */ }
};

function bodyFor(alert, conds, price, value) {
  const parts = [`Price ${spec.fmtNum(price)}`];
  const first = conds[0];
  if (first && first.left && first.left.id !== 'PRICE' && Number.isFinite(value)) {
    parts.push(`${spec.describeSeries(first.left)} ${spec.fmtNum(Math.round(value * 1e4) / 1e4)}`);
  }
  if (alert.note) parts.push(alert.note);
  return parts.join(' · ');
}

async function deliver(alert, alertSpec, { price, value, now }) {
  const symbol = alert.symbol;
  const template = alert.message || spec.defaultMessage({ symbol, conditions: alertSpec.conditions, interval: alertSpec.interval });
  const title = spec.renderMessage(template, { symbol, price, interval: alertSpec.interval, time: now }).slice(0, 200);
  const message = bodyFor(alert, alertSpec.conditions, price, value);
  const link = `/trade?symbol=${encodeURIComponent(symbol)}`;
  const channels = alertSpec.channels || spec.DEFAULT_CHANNELS;

  emit(alert.userId, {
    event: 'triggered',
    alertId: String(alert._id),
    symbol,
    title,
    message,
    link,
    toast: channels.toast !== false,
    price,
    at: now,
  });

  if (channels.app !== false) {
    try {
      const notificationService = require('./notificationService');
      await notificationService.sendToUser(alert.userId, {
        type: 'PRICE_ALERT',
        title,
        message,
        link,
        status: 'success',
        data: { symbol, alertId: String(alert._id) },
      });
    } catch (e) { console.warn('[alerts] bell notification failed:', e.message); }
    try {
      const pushService = require('./pushService');
      await pushService.sendToUser({
        userId: alert.userId,
        title,
        body: message,
        data: { type: 'PRICE_ALERT', symbol, alertId: String(alert._id), link },
      });
    } catch (e) { /* push is best-effort (FCM may be unconfigured) */ }
  }

  if (channels.email) {
    try {
      const User = require('../models/User');
      const user = await User.findById(alert.userId).setOptions({ tenant: false }).select('email tenantId').lean();
      if (user && user.email) {
        await require('./emailService').sendAlertTriggered({ to: user.email, tenantId: user.tenantId, symbol, title, message });
      }
    } catch (e) { console.warn('[alerts] email failed:', e.message); }
  }
}

async function expireDue(now) {
  const due = await PriceAlert.find({ isActive: true, expiresAt: { $ne: null, $lte: new Date(now) } })
    .select('_id userId symbol')
    .limit(1000)
    .lean();
  if (!due.length) return;
  await PriceAlert.updateMany(
    { _id: { $in: due.map((a) => a._id) } },
    { $set: { isActive: false, expiredAt: new Date(now) } }
  );
  for (const a of due) {
    forget(a._id);
    emit(a.userId, { event: 'expired', alertId: String(a._id), symbol: a.symbol });
  }
}

/** One pass. Safe to call every few seconds; the worker guards re-entry. */
async function runAlerts({ now = Date.now() } = {}) {
  await expireDue(now);

  const alerts = await PriceAlert.find({ isActive: true }).limit(MAX_ALERTS_PER_TICK).lean();
  if (!alerts.length) {
    if (memState.size) memState.clear();
    return { evaluated: 0, fired: 0 };
  }

  // Forget state for alerts that are gone or paused.
  const liveIds = new Set(alerts.map((a) => String(a._id)));
  for (const id of memState.keys()) if (!liveIds.has(id)) memState.delete(id);

  const symbols = [...new Set(alerts.map((a) => a.symbol))];
  const insts = await Instrument.find({ symbol: { $in: symbols } }).select('symbol lastPrice').lean();
  const priceOf = new Map(insts.map((i) => [i.symbol, Number(i.lastPrice)]));

  const candleCache = new Map(); // `${symbol}|${interval}` → { limit, rows }
  const loadBars = async (symbol, interval, limit, livePrice) => {
    const key = `${symbol}|${interval}`;
    let hit = candleCache.get(key);
    if (!hit || hit.limit < limit) {
      const rows = await getCandles(symbol, interval, limit);
      hit = { limit, rows };
      candleCache.set(key, hit);
    }
    const tfMs = spec.INTERVAL_MS[interval];
    return evalr.barsFromCandles(hit.rows.slice(0, limit), { livePrice, now, tfMs });
  };

  let fired = 0;
  for (const alert of alerts) {
    const id = String(alert._id);
    try {
      const alertSpec = spec.specOf(alert);
      if (!alertSpec.conditions.length) continue;
      const price = priceOf.get(alert.symbol);
      if (!Number.isFinite(price) || price <= 0) continue;
      const tfMs = spec.INTERVAL_MS[alertSpec.interval] || 60000;

      let bars;
      if (evalr.priceOnly(alertSpec)) {
        const t = Math.floor(now / tfMs) * tfMs;
        bars = [{ t, open: price, high: price, low: price, close: price, volume: 0 }];
      } else {
        bars = await loadBars(alert.symbol, alertSpec.interval, evalr.lookbackFor(alertSpec, tfMs), price);
        if (bars.length < 2) continue;
      }

      const state = memState.get(id) || { lastFiredBar: alert.lastFiredBarTime ?? null };
      const armedAt = alert.armedAt ? new Date(alert.armedAt).getTime() : new Date(alert.createdAt).getTime();
      const res = evalr.evaluate({ spec: alertSpec, bars, tfMs, now, armedAt, state });
      memState.set(id, res.state);
      if (!res.fired) continue;

      const once = alertSpec.trigger === 'ONCE';
      // Claimed atomically: a duplicate worker (or a pause that just landed)
      // must not deliver an alert that is no longer active.
      const claimed = await PriceAlert.findOneAndUpdate(
        { _id: alert._id, isActive: true },
        {
          $set: {
            triggeredAt: new Date(now),
            triggeredPrice: String(price),
            lastFiredBarTime: res.barTime,
            ...(once ? { isActive: false } : {}),
          },
          $inc: { triggerCount: 1 },
        },
        { new: true }
      ).setOptions({ tenant: false }).lean();
      if (!claimed) { forget(id); continue; }
      if (once) forget(id);

      fired += 1;
      await deliver(claimed, alertSpec, { price, value: res.value, now });
    } catch (e) {
      console.warn(`[alerts] alert ${id} failed:`, e.message);
    }
  }
  return { evaluated: alerts.length, fired };
}

module.exports = { runAlerts, forget, _memState: memState };
