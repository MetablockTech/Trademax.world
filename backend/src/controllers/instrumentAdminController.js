/**
 * instrumentAdminController.js — HTTP surface for Instrument Management.
 *
 * Thin on purpose: every decision, guard and audit write lives in
 * services/instrumentAdmin.service.js, so the same behaviour applies whether it
 * is triggered from the admin UI, a script, or a future automation. This layer
 * only parses input and hands over the acting admin's identity.
 */
const { sendSuccess, asyncHandler, AppError } = require('../utils/errors');
const instrumentAdmin = require('../services/instrumentAdmin.service');
const autoAdd = require('../services/instrumentAutoAdd');
const settings = require('../services/systemSettings.service');
const { AuditLog } = require('../models/index');

// Who is acting, for the audit trail. `ip` is recorded because a disable can
// cancel orders and close positions for real users.
const _admin = (req) => ({ id: req.userId, role: req.user?.role, ip: req.ip });

/** GET /admin/instruments/:symbol/impact — what a disable would affect now. */
const impact = asyncHandler(async (req, res) => {
  sendSuccess(res, await instrumentAdmin.getImpact(req.params.symbol));
});

/**
 * POST /admin/instruments/:symbol/disable
 * Body: { openPositionAction, continueMarketData, showToUsers, reason }
 */
const disable = asyncHandler(async (req, res) => {
  const { openPositionAction, continueMarketData, showToUsers, reason } = req.body || {};
  const result = await instrumentAdmin.disableInstrument({
    symbolOrId: req.params.symbol,
    openPositionAction: openPositionAction || 'KEEP_OPEN',
    // Both default ON when unspecified: keeping data and visibility is the
    // non-destructive choice, and gaps in price history cannot be backfilled.
    continueMarketData: continueMarketData !== false,
    showToUsers: showToUsers !== false,
    reason,
    admin: _admin(req),
  });
  sendSuccess(res, result);
});

/** POST /admin/instruments/:symbol/enable */
const enable = asyncHandler(async (req, res) => {
  sendSuccess(res, await instrumentAdmin.enableInstrument({
    symbolOrId: req.params.symbol,
    reason: req.body?.reason,
    admin: _admin(req),
  }));
});

/** PATCH /admin/instruments/:symbol/flags — { marketDataEnabled, userVisible } */
const flags = asyncHandler(async (req, res) => {
  const { marketDataEnabled, userVisible, reason } = req.body || {};
  if (marketDataEnabled === undefined && userVisible === undefined) {
    throw new AppError('Provide marketDataEnabled and/or userVisible', 400, 'NOTHING_TO_UPDATE');
  }
  sendSuccess(res, await instrumentAdmin.updateFlags({
    symbolOrId: req.params.symbol, marketDataEnabled, userVisible, reason, admin: _admin(req),
  }));
});

/**
 * POST /admin/instruments/:symbol/ban — { banned: bool, note? }
 *
 * Security under ban (e.g. the exchange's F&O ban list). While banned, new
 * exposure is refused with "Security is under ban"; squaring off stays open
 * (orderRouter.assertNotBanned). Platform-wide, like the catalogue itself.
 */
const ban = asyncHandler(async (req, res) => {
  const { banned, note } = req.body || {};
  if (typeof banned !== 'boolean') throw new AppError('banned must be true or false', 400, 'INVALID_VALUE');
  const Instrument = require('../models/Instrument');
  const key = String(req.params.symbol || '');
  const query = /^[a-f0-9]{24}$/i.test(key) ? { _id: key } : { symbol: key.toUpperCase() };
  const cleanNote = note ? String(note).trim().slice(0, 140) : null;
  const inst = await Instrument.findOneAndUpdate(
    query,
    {
      $set: banned
        ? { isBanned: true, banMeta: { at: new Date(), by: req.userId, note: cleanNote } }
        : { isBanned: false, banMeta: { at: null, by: null, note: null } },
    },
    { new: true }
  ).select('symbol isBanned banMeta').lean();
  if (!inst) throw new AppError('Instrument not found', 404, 'INSTRUMENT_NOT_FOUND');
  try {
    await AuditLog.create({
      actorId: req.userId, actorRole: req.user?.role,
      action: banned ? 'INSTRUMENT_BAN' : 'INSTRUMENT_UNBAN',
      targetType: 'INSTRUMENT', targetId: inst.symbol, metadata: { note: cleanNote },
      ip: req.ip, userAgent: req.headers['user-agent'],
    });
  } catch (_) { /* non-fatal */ }
  sendSuccess(res, inst);
});

/** GET /admin/instruments/auto-add */
const getAutoAdd = asyncHandler(async (req, res) => {
  sendSuccess(res, { enabled: await autoAdd.isEnabled() });
});

/**
 * PUT /admin/instruments/auto-add — { enabled: bool }
 *
 * Turning it ON also kicks a sync so instruments that appeared in the source
 * feed while it was off get picked up, rather than waiting for the next daily
 * pass. The sync upserts on `symbol`, so re-running it cannot duplicate
 * anything that already exists. Fired without awaiting — a scrip-master pass
 * takes far longer than an HTTP request should.
 */
const setAutoAdd = asyncHandler(async (req, res) => {
  const enabled = req.body?.enabled;
  if (typeof enabled !== 'boolean') throw new AppError('enabled must be a boolean', 400, 'INVALID_VALUE');

  const before = await autoAdd.isEnabled();
  await settings.setSetting(autoAdd.KEY, enabled, req.userId);

  let resyncStarted = false;
  if (enabled && !before) {
    resyncStarted = true;
    setImmediate(() => {
      require('../services/dhanInstrumentSync')
        .syncAll()
        .then((r) => console.log('[instrumentAdmin] auto-add resync:', JSON.stringify(r)))
        .catch((e) => console.error('[instrumentAdmin] auto-add resync failed:', e.message));
    });
  }

  try {
    await AuditLog.create({
      actorId: req.userId,
      actorRole: req.user?.role || 'ADMIN',
      action: 'INSTRUMENT_AUTO_ADD_CHANGED',
      targetType: 'SETTING',
      targetId: autoAdd.KEY,
      metadata: { before, after: enabled, resyncStarted },
      ip: req.ip,
    });
  } catch (e) {
    console.error('[instrumentAdmin] audit write failed:', e.message);
  }

  sendSuccess(res, { enabled, resyncStarted });
});

module.exports = { impact, disable, enable, flags, ban, getAutoAdd, setAutoAdd };
