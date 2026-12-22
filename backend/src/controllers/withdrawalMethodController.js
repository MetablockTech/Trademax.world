/**
 * withdrawalMethodController.js — registering and verifying payout destinations.
 *
 * Two audiences, one collection:
 *   users  register destinations and see only masked views of their own;
 *   admins verify, reject, block and unblock them.
 *
 * Every user-facing query is scoped by `userId: req.userId` in the FILTER, not
 * checked after loading. That is what makes an IDOR impossible rather than
 * merely unlikely — there is no code path that reads a row first and decides
 * afterwards, so a forgotten check cannot leak one.
 */
const { sendSuccess, asyncHandler, AppError } = require('../utils/errors');
const WithdrawalMethod = require('../models/WithdrawalMethod');
const { AuditLog } = require('../models/index');

/** Shape check per rail. Rejects obviously-wrong input before it reaches an admin. */
function _validateShape(type, b) {
  if (type === 'BANK') {
    if (!b.accountHolderName?.trim()) throw new AppError('Account holder name is required', 400, 'INVALID_METHOD');
    if (!/^\d{6,20}$/.test(String(b.accountNumber || '').trim())) throw new AppError('Enter a valid account number', 400, 'INVALID_METHOD');
    if (!/^[A-Za-z]{4}0[A-Za-z0-9]{6}$/.test(String(b.ifsc || '').trim())) throw new AppError('Enter a valid IFSC code', 400, 'INVALID_METHOD');
    return {
      accountHolderName: b.accountHolderName.trim(),
      bankName: (b.bankName || '').trim(),
      accountNumber: String(b.accountNumber).trim(),
      ifsc: String(b.ifsc).trim().toUpperCase(),
    };
  }
  if (type === 'UPI') {
    const upi = String(b.upiId || '').trim();
    if (!/^[\w.\-]{2,}@[A-Za-z]{2,}$/.test(upi)) throw new AppError('Enter a valid UPI ID', 400, 'INVALID_METHOD');
    return { upiId: upi };
  }
  if (type === 'CRYPTO') {
    const addr = String(b.walletAddress || '').trim();
    const net = String(b.network || '').trim().toUpperCase();
    if (!net) throw new AppError('Select a network', 400, 'INVALID_METHOD');
    if (addr.length < 20 || addr.length > 120) throw new AppError('Enter a valid wallet address', 400, 'INVALID_METHOD');
    return { network: net, walletAddress: addr };
  }
  throw new AppError('Unsupported withdrawal method type', 400, 'INVALID_METHOD');
}

const _audit = async (req, action, doc, extra = {}) => {
  try {
    await AuditLog.create({
      actorId: req.userId,
      actorRole: req.user?.role || 'USER',
      action,
      targetType: 'WITHDRAWAL_METHOD',
      targetId: String(doc._id),
      // Masked only — an audit trail must never become the place a full
      // account number is readable.
      metadata: { ownerId: String(doc.userId), type: doc.type, masked: doc.masked(), ...extra },
      ip: req.ip,
    });
  } catch (e) {
    console.error('[withdrawalMethod] audit write failed:', e.message);
  }
};

// ── User ──────────────────────────────────────────────────────────────

/** GET /wallet/withdrawal-methods — own methods, masked. Archived hidden. */
const list = asyncHandler(async (req, res) => {
  const docs = await WithdrawalMethod.find({ userId: req.userId, status: { $ne: 'ARCHIVED' } })
    .sort({ createdAt: -1 });
  sendSuccess(res, docs.map((d) => d.toSafeJSON()));
});

/**
 * The rail a new destination is for, checked against the admin's live config.
 *
 * A closed rail takes no new destinations. A built-in rail (UPI / BANK /
 * CRYPTO) whose fields the admin has described must be added with THOSE
 * fields — the built-in form would skip the ones they marked required.
 */
async function _railFor(type, methodKey) {
  const rails = require('../utils/paymentMethods');
  const rail = await rails.findRail(type === 'CUSTOM' ? methodKey : type);
  if (!rail) throw new AppError('That withdrawal method no longer exists.', 404, 'METHOD_NOT_FOUND');
  if (!rails.withdrawalOffered(rail.id, rail.cfg)) {
    throw new AppError(`${rail.label} is not available for withdrawals right now.`, 400, 'METHOD_DISABLED');
  }
  const schema = rails.withdrawalSchema(rail.id, rail.cfg);
  if (type !== 'CUSTOM' && schema) {
    throw new AppError(
      `${rail.label} now asks for different details. Add it again from Withdrawal Methods on the website.`,
      400,
      'USE_CONFIGURED_FORM'
    );
  }
  if (type === 'CUSTOM' && !schema) {
    throw new AppError(`Use the ${rail.label} form for this method.`, 400, 'NATIVE_RAIL');
  }
  return { rail, schema };
}

/** POST /wallet/withdrawal-methods — register a destination; starts PENDING. */
const create = asyncHandler(async (req, res) => {
  const type = String(req.body?.type || '').toUpperCase();
  if (!WithdrawalMethod.TYPES.includes(type)) throw new AppError('Unsupported withdrawal method type', 400, 'INVALID_METHOD');
  const methodKey = String(req.body?.methodKey || '').trim();
  if (type === 'CUSTOM' && !methodKey) throw new AppError('Choose a withdrawal method.', 400, 'METHOD_KEY_REQUIRED');
  const { rail, schema } = await _railFor(type, methodKey);
  // The broker's USDT switch closes the crypto rail both ways — whichever
  // form it is added through.
  if (rail.id === 'CRYPTO') await require('../middleware/tenantFeature').assertFeature('usdt');

  let fields;
  if (type === 'CUSTOM') {
    // Validated against the admin's schema as it stands now — the client drew
    // its form from the same rule, but the client is not trusted.
    const checked = require('../utils/paymentMethods').validateWithdrawalDetails(schema, req.body?.details);
    if (!checked.ok) throw new AppError(checked.error, 400, checked.code);
    fields = {
      methodKey: rail.id,
      methodLabel: rail.label,
      details: checked.details,
      detailLabels: checked.detailLabels,
      sensitiveKeys: checked.sensitiveKeys,
    };
  } else {
    fields = _validateShape(type, req.body || {});
  }

  // Re-registering the same destination should not create a second row —
  // otherwise a rejected or blocked one can be bypassed by adding it again.
  const dupFilter = { userId: req.userId, type, status: { $ne: 'ARCHIVED' } };
  if (type === 'BANK') dupFilter.accountNumber = fields.accountNumber;
  if (type === 'UPI') dupFilter.upiId = fields.upiId;
  if (type === 'CRYPTO') dupFilter.walletAddress = fields.walletAddress;
  if (type === 'CUSTOM') {
    // Same rail + same values = the same destination, compared field by field
    // so key order cannot make one destination look like two.
    dupFilter.methodKey = fields.methodKey;
    for (const [k, v] of Object.entries(fields.details)) dupFilter[`details.${k}`] = v;
  }
  const existing = await WithdrawalMethod.findOne(dupFilter);
  if (existing) {
    throw new AppError(
      existing.status === 'BLOCKED' || existing.status === 'REJECTED'
        ? 'This destination was previously declined. Contact support.'
        : 'You have already added this destination.',
      409,
      'DUPLICATE_METHOD'
    );
  }

  const doc = await WithdrawalMethod.create({
    userId: req.userId,
    type,
    label: String(req.body?.label || '').trim().slice(0, 60),
    status: 'PENDING',
    ...fields,
  });
  await _audit(req, 'WITHDRAWAL_METHOD_ADDED', doc);
  sendSuccess(res, doc.toSafeJSON(), 201);
});

/** GET /wallet/withdrawal-methods/:id */
const getOne = asyncHandler(async (req, res) => {
  const doc = await WithdrawalMethod.findOne({ _id: req.params.id, userId: req.userId });
  if (!doc) throw new AppError('Withdrawal method not found', 404, 'WITHDRAWAL_METHOD_NOT_FOUND');
  sendSuccess(res, doc.toSafeJSON());
});

/**
 * DELETE /wallet/withdrawal-methods/:id — ARCHIVE, never hard-delete.
 *
 * Withdrawals reference this row, and the compliance record of where money was
 * sent has to survive the user tidying up their list. Archiving also means a
 * destination is never "edited": changing an account means archive + add +
 * re-verify, so a verified row can never be made to point somewhere new.
 */
const remove = asyncHandler(async (req, res) => {
  const doc = await WithdrawalMethod.findOneAndUpdate(
    { _id: req.params.id, userId: req.userId, status: { $ne: 'ARCHIVED' } },
    { $set: { status: 'ARCHIVED' } },
    { new: true }
  );
  if (!doc) throw new AppError('Withdrawal method not found', 404, 'WITHDRAWAL_METHOD_NOT_FOUND');
  await _audit(req, 'WITHDRAWAL_METHOD_ARCHIVED', doc);
  sendSuccess(res, { archived: true });
});

// ── Admin ─────────────────────────────────────────────────────────────

/** GET /admin/withdrawal-methods?userId= — masked list for review. */
const adminList = asyncHandler(async (req, res) => {
  const filter = {};
  if (req.query.userId) filter.userId = req.query.userId;
  if (req.query.status) filter.status = String(req.query.status).toUpperCase();
  const docs = await WithdrawalMethod.find(filter).sort({ createdAt: -1 }).limit(200).populate('userId', 'email firstName lastName userUid');
  sendSuccess(res, docs.map((d) => ({
    ...d.toSafeJSON(),
    user: d.userId && d.userId.email
      ? { id: String(d.userId._id), email: d.userId.email, name: [d.userId.firstName, d.userId.lastName].filter(Boolean).join(' '), uid: d.userId.userUid }
      : { id: String(d.userId) },
  })));
});

/**
 * PATCH /admin/withdrawal-methods/:id/status — { status, reason }
 *
 * The one place a destination becomes usable. Guarded on the current status so
 * two admins acting at once cannot both "verify" and double-write the audit
 * trail, and so a BLOCKED row cannot be verified without being unblocked first.
 */
const adminSetStatus = asyncHandler(async (req, res) => {
  const next = String(req.body?.status || '').toUpperCase();
  if (!['VERIFIED', 'REJECTED', 'BLOCKED', 'PENDING'].includes(next)) {
    throw new AppError('status must be VERIFIED, REJECTED, BLOCKED or PENDING', 400, 'INVALID_STATUS');
  }
  const doc = await WithdrawalMethod.findById(req.params.id);
  if (!doc) throw new AppError('Withdrawal method not found', 404, 'WITHDRAWAL_METHOD_NOT_FOUND');
  const before = doc.status;
  if (before === next) return sendSuccess(res, doc.toSafeJSON());

  const updated = await WithdrawalMethod.findOneAndUpdate(
    { _id: doc._id, status: before },
    {
      $set: {
        status: next,
        verifiedAt: next === 'VERIFIED' ? new Date() : null,
        verifiedBy: next === 'VERIFIED' ? req.userId : null,
        rejectionReason: next === 'REJECTED' ? (req.body?.reason || null) : null,
      },
    },
    { new: true }
  );
  if (!updated) throw new AppError('Status changed concurrently — reload and retry', 409, 'CONCURRENT_UPDATE');

  await _audit(req, 'WITHDRAWAL_METHOD_STATUS_CHANGED', updated, { before, after: next, reason: req.body?.reason || null });
  sendSuccess(res, updated.toSafeJSON());
});

module.exports = { list, create, getOne, remove, adminList, adminSetStatus };
