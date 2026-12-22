/**
 * copyFeePeriods.service — monthly performance-fee buckets and the
 * qualification rule that decides whether a month's fee is released.
 *
 * Built by AGGREGATING CopyTradeEarnings, never by writing alongside it, so:
 *   • it can be rebuilt from scratch at any time and still reconcile
 *   • turning it on changes no money flow — it is a read model first
 *
 * ── The rule ─────────────────────────────────────────────────────────
 * A month qualifies when the master's LIFETIME P&L, charges included, is
 * positive. The point is that a master who is overall losing should not earn
 * on their individual winners, so the test is deliberately lifetime rather
 * than month-only: a single lucky month cannot unlock fees for a master who
 * is down overall.
 *
 * That reading comes from the spec ("lifetime me profitable hai ya nahi,
 * including charges"); the same spec elsewhere describes a month-only test.
 * Both are one line apart — see `qualifies()` — so switching is a one-line
 * change if the month-only reading turns out to be the intended one.
 *
 * NOTHING here pays anyone. `release()` marks a bucket RELEASED; wiring that
 * to an actual wallet credit is a separate, deliberate step.
 */
const mongoose = require('mongoose');
const MasterFeePeriod = require('../models/MasterFeePeriod');
const CopyTradeEarnings = require('../models/CopyTradeEarnings');
const CopyRelation = require('../models/CopyRelation');
const CopyBox = require('../models/CopyBox');
const TraderProfile = require('../models/TraderProfile');

const oid = (id) => (id instanceof mongoose.Types.ObjectId ? id : mongoose.Types.ObjectId.createFromHexString(String(id)));
const round2 = (x) => Math.round((Number(x) || 0) * 100) / 100;

/** 'YYYY-MM' for a date, in UTC. */
const periodOf = (d = new Date()) => {
  const dt = new Date(d);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
};

const currentPeriod = () => periodOf(new Date());

/**
 * THE RULE. Returns { ok, reason, pnl }.
 * @param {number} lifetimePnlUsd  master P&L including charges
 */
function qualifies(lifetimePnlUsd) {
  const pnl = Number(lifetimePnlUsd) || 0;
  return pnl > 0
    ? { ok: true, reason: `Lifetime P&L ${round2(pnl)} USD is positive`, pnl }
    : { ok: false, reason: `Lifetime P&L ${round2(pnl)} USD is not positive`, pnl };
}

/**
 * Rebuild the buckets from CopyTradeEarnings.
 *
 * An earnings row knows its relation, and the relation knows the box — the
 * earnings row itself carries no boxId — so the join happens here rather than
 * in a single aggregation, which also keeps this readable.
 *
 * @param {object} [opts]
 * @param {string} [opts.masterId] limit the rebuild to one master
 * @returns {Promise<{periods:number, earnings:number}>}
 */
async function rebuild({ masterId } = {}) {
  const match = masterId ? { masterId: oid(masterId) } : {};

  // relationId → boxId, for every relation touched by the earnings we rebuild.
  const relIds = await CopyTradeEarnings.distinct('relationId', match);
  const rels = await CopyRelation.find({ _id: { $in: relIds.filter(Boolean) } })
    .select('masterBoxId').lean();
  const boxOf = new Map(rels.map((r) => [String(r._id), r.masterBoxId ? String(r.masterBoxId) : null]));

  const rows = await CopyTradeEarnings.find(match)
    .select('masterId relationId feeAmountUsd createdAt').lean();

  const buckets = new Map(); // `${boxId}|${period}` → { masterId, boxId, period, collectedUsd, n }
  for (const r of rows) {
    const boxId = boxOf.get(String(r.relationId));
    if (!boxId) continue; // an earning with no strategy behind it can't be bucketed
    const period = periodOf(r.createdAt);
    const key = `${boxId}|${period}`;
    const cur = buckets.get(key) || { masterId: r.masterId, boxId, period, collectedUsd: 0, n: 0 };
    cur.collectedUsd += Number(r.feeAmountUsd) || 0;
    cur.n += 1;
    buckets.set(key, cur);
  }

  // bulkWrite runs no query middleware, so tenantScope stamps nothing here:
  // each period is its master's broker's, named on insert.
  const tenantService = require('./tenantService');
  const tenantOf = new Map();
  for (const b of buckets.values()) {
    const k = String(b.masterId);
    // eslint-disable-next-line no-await-in-loop
    if (!tenantOf.has(k)) tenantOf.set(k, await tenantService.tenantIdForUser(b.masterId));
  }
  const ops = [...buckets.values()].map((b) => ({
    updateOne: {
      filter: { boxId: oid(b.boxId), period: b.period },
      // Only the aggregate columns are rewritten — status, evaluation and
      // withdrawal history are decisions, and a rebuild must not undo them.
      update: {
        $set: { masterId: b.masterId, collectedUsd: round2(b.collectedUsd), earningsCount: b.n },
        $setOnInsert: { status: 'PENDING', ...(tenantOf.get(String(b.masterId)) ? { tenantId: oid(tenantOf.get(String(b.masterId))) } : {}) },
      },
      upsert: true,
    },
  }));
  if (ops.length) await MasterFeePeriod.bulkWrite(ops, { ordered: false });

  return { periods: ops.length, earnings: rows.length };
}

/**
 * Evaluate every CLOSED, still-PENDING bucket and mark it ELIGIBLE or REJECTED.
 * The current month is left alone — it is not over yet.
 * @returns {Promise<{evaluated:number, eligible:number, rejected:number}>}
 */
async function evaluateClosedPeriods({ masterId } = {}) {
  const now = currentPeriod();
  const q = { status: 'PENDING', period: { $lt: now }, ...(masterId ? { masterId: oid(masterId) } : {}) };
  const pending = await MasterFeePeriod.find(q).lean();
  if (!pending.length) return { evaluated: 0, eligible: 0, rejected: 0 };

  const masterIds = [...new Set(pending.map((p) => String(p.masterId)))];
  const profiles = await TraderProfile.find({ userId: { $in: masterIds.map(oid) } })
    .select('userId cumulativePnl revenueLocked').lean();
  const pnlOf = new Map(profiles.map((p) => [String(p.userId), Number(p.cumulativePnl) || 0]));
  const lockedOf = new Map(profiles.map((p) => [String(p.userId), !!p.revenueLocked]));

  let eligible = 0; let rejected = 0;
  const ops = pending.map((p) => {
    const pnl = pnlOf.get(String(p.masterId)) || 0;
    const verdict = qualifies(pnl);
    // An admin revenue lock holds the money without deciding against the
    // master — the bucket stays PENDING rather than being rejected.
    if (lockedOf.get(String(p.masterId))) return null;
    if (verdict.ok) eligible += 1; else rejected += 1;
    return {
      updateOne: {
        filter: { _id: p._id },
        update: {
          $set: {
            status: verdict.ok ? 'ELIGIBLE' : 'REJECTED',
            evaluatedPnlUsd: round2(verdict.pnl),
            evaluatedAt: new Date(),
            reason: verdict.reason,
          },
        },
      },
    };
  }).filter(Boolean);

  if (ops.length) await MasterFeePeriod.bulkWrite(ops, { ordered: false });
  return { evaluated: ops.length, eligible, rejected };
}

/**
 * Mark an ELIGIBLE bucket as paid out. Does not touch a wallet.
 *
 * The transition is a CONDITIONAL update rather than read-modify-write, so two
 * concurrent releases (a double-clicked button, a retried request) cannot both
 * succeed and report the same money paid twice. `released` says whether this
 * call is the one that made the change.
 *
 * @returns {Promise<{doc: object|null, released: boolean}>}
 */
async function release(periodId, { reason } = {}) {
  const doc = await MasterFeePeriod.findOneAndUpdate(
    { _id: periodId, status: 'ELIGIBLE' },
    [{
      $set: {
        status: 'RELEASED',
        releasedAt: new Date(),
        withdrawnUsd: '$collectedUsd',
        ...(reason ? { reason } : {}),
      },
    }],
    { new: true }
  );
  if (doc) return { doc, released: true };
  // Either it doesn't exist, or it was not ELIGIBLE — tell those apart.
  const existing = await MasterFeePeriod.findById(periodId);
  return { doc: existing, released: false };
}

/**
 * Fee totals per strategy, shaped for the admin table.
 * @param {string[]} boxIds
 * @returns {Promise<Map<string, {collected, withdrawn, pending, readyThisMonth, pendingThisMonth, withdrawnThisMonth}>>}
 */
async function summaryByBox(boxIds = []) {
  const ids = boxIds.filter(Boolean).map(oid);
  const out = new Map();
  if (!ids.length) return out;

  const rows = await MasterFeePeriod.find({ boxId: { $in: ids } })
    .select('boxId period collectedUsd withdrawnUsd status').lean();

  const now = currentPeriod();
  for (const r of rows) {
    const k = String(r.boxId);
    const s = out.get(k) || {
      collected: 0, withdrawn: 0, pending: 0, ready: 0,
      readyThisMonth: 0, pendingThisMonth: 0, withdrawnThisMonth: 0,
    };
    const amt = Number(r.collectedUsd) || 0;
    s.collected += amt;
    s.withdrawn += Number(r.withdrawnUsd) || 0;
    // PENDING + REJECTED are both "not withdrawable" — the mockup's
    // "Lifetime Fee Pending" column is that whole bucket.
    if (r.status === 'PENDING' || r.status === 'REJECTED') s.pending += amt;
    if (r.status === 'ELIGIBLE') s.ready += amt;
    if (r.period === now) {
      if (r.status === 'ELIGIBLE') s.readyThisMonth += amt;
      else if (r.status === 'RELEASED') s.withdrawnThisMonth += Number(r.withdrawnUsd) || 0;
      else s.pendingThisMonth += amt;
    }
    out.set(k, s);
  }
  for (const [k, s] of out) {
    out.set(k, Object.fromEntries(Object.entries(s).map(([kk, v]) => [kk, round2(v)])));
  }
  return out;
}

/** Same totals rolled up per master. */
async function summaryByMaster(masterIds = []) {
  const ids = masterIds.filter(Boolean).map(oid);
  const out = new Map();
  if (!ids.length) return out;

  const rows = await MasterFeePeriod.find({ masterId: { $in: ids } })
    .select('masterId period collectedUsd withdrawnUsd status').lean();

  const now = currentPeriod();
  for (const r of rows) {
    const k = String(r.masterId);
    const s = out.get(k) || {
      collected: 0, withdrawn: 0, pending: 0, ready: 0,
      readyThisMonth: 0, pendingThisMonth: 0, withdrawnThisMonth: 0,
    };
    const amt = Number(r.collectedUsd) || 0;
    s.collected += amt;
    s.withdrawn += Number(r.withdrawnUsd) || 0;
    if (r.status === 'PENDING' || r.status === 'REJECTED') s.pending += amt;
    if (r.status === 'ELIGIBLE') s.ready += amt;
    if (r.period === now) {
      if (r.status === 'ELIGIBLE') s.readyThisMonth += amt;
      else if (r.status === 'RELEASED') s.withdrawnThisMonth += Number(r.withdrawnUsd) || 0;
      else s.pendingThisMonth += amt;
    }
    out.set(k, s);
  }
  for (const [k, s] of out) {
    out.set(k, Object.fromEntries(Object.entries(s).map(([kk, v]) => [kk, round2(v)])));
  }
  return out;
}

/** Platform-wide totals for the stat cards. */
async function platformTotals({ period } = {}) {
  const match = period ? { period } : {};
  const [agg] = await MasterFeePeriod.aggregate([
    { $match: match },
    {
      $group: {
        _id: null,
        collected: { $sum: '$collectedUsd' },
        withdrawn: { $sum: '$withdrawnUsd' },
        eligible: { $sum: { $cond: [{ $eq: ['$status', 'ELIGIBLE'] }, '$collectedUsd', 0] } },
        locked: { $sum: { $cond: [{ $in: ['$status', ['PENDING', 'REJECTED']] }, '$collectedUsd', 0] } },
        eligibleCount: { $sum: { $cond: [{ $eq: ['$status', 'ELIGIBLE'] }, 1, 0] } },
        pendingCount: { $sum: { $cond: [{ $eq: ['$status', 'PENDING'] }, 1, 0] } },
        rejectedCount: { $sum: { $cond: [{ $eq: ['$status', 'REJECTED'] }, 1, 0] } },
      },
    },
  ]);
  return {
    collected: round2(agg?.collected), withdrawn: round2(agg?.withdrawn),
    eligible: round2(agg?.eligible), locked: round2(agg?.locked),
    eligibleCount: agg?.eligibleCount || 0,
    pendingCount: agg?.pendingCount || 0,
    rejectedCount: agg?.rejectedCount || 0,
  };
}

module.exports = {
  periodOf, currentPeriod, qualifies,
  rebuild, evaluateClosedPeriods, release,
  summaryByBox, summaryByMaster, platformTotals,
};
