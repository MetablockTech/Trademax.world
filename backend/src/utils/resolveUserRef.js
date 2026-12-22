/**
 * Turn whatever an admin pasted into a user.
 *
 * The manual wallet credit / debit endpoints took `userId` from the body and
 * handed it straight to a mongoose query. Anything that was not a full 24-hex
 * ObjectId — an email, the USR-prefixed user id the admin panel actually
 * displays, a half-copied id — produced a CastError, and nothing maps a
 * CastError to a status, so the admin got a 500 while crediting someone's
 * wallet. A 500 there is the worst possible answer: it says "the server
 * broke", not "I could not find that user", so the natural next move is to
 * try again, and an admin retrying a credit is how someone gets paid twice.
 *
 * Accepts, in order:
 *   • a full ObjectId                     — exact
 *   • an email                            — exact, case-insensitive
 *   • a userUid (e.g. USR100245)          — exact, case-insensitive
 *   • a fragment of any of those          — only if it matches exactly ONE
 *
 * An ambiguous fragment is REFUSED rather than resolved to the first match.
 * Picking one of several users to credit is not a guess anybody should make
 * on the admin's behalf.
 */
const mongoose = require('mongoose');
const { AppError } = require('./errors');

/** Escapes a value for safe use inside a RegExp. */
const escapeRx = (v) => String(v).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const isObjectId = (v) => mongoose.Types.ObjectId.isValid(String(v)) && String(v).length === 24;

/**
 * @param {string} ref            what the admin typed or pasted
 * @param {object} [opts]
 * @param {string} [opts.label]   how to name the field in errors
 * @returns {Promise<object>}     a lean user with _id, email, userUid
 * @throws {AppError} 400 USER_REF_REQUIRED | 404 USER_NOT_FOUND | 409 USER_REF_AMBIGUOUS
 */
async function resolveUserRef(ref, { label = 'user' } = {}) {
  const User = require('../models/User');

  const raw = String(ref == null ? '' : ref).trim();
  if (!raw) throw new AppError(`A ${label} is required`, 400, 'USER_REF_REQUIRED');

  const select = '_id email userUid firstName lastName';

  // 1. An exact id — the common case, and the only one that needs no search.
  if (isObjectId(raw)) {
    const byId = await User.findById(raw).select(select).lean();
    if (byId) return byId;
    // A well-formed id that matches nobody is a 404, not a fall-through to a
    // fragment search: it cannot be a fragment, it is a whole id.
    throw new AppError(`No ${label} with id ${raw}`, 404, 'USER_NOT_FOUND');
  }

  // 2. Exact email or userUid. Anchored and case-insensitive, because an admin
  //    copying from a mail client gets whatever casing the sender used.
  const exact = new RegExp(`^${escapeRx(raw)}$`, 'i');
  //    An email is unique only PER BROKER: on the platform's console (which
  //    sees every broker) two people can share one, and a findOne would pick
  //    either — moving money in the wrong broker's wallet. Two → ask for the id.
  const exactHits = await User.find({ $or: [{ email: exact }, { userUid: exact }] })
    .select(`${select} tenantId`).limit(2).lean();
  if (exactHits.length > 1) {
    throw new AppError(
      `"${raw}" matches ${exactHits.length} accounts (the same email at different brokers). Use the user id: ${exactHits.map((u) => u.userUid || u._id).join(', ')}.`,
      409,
      'USER_REF_AMBIGUOUS',
    );
  }
  if (exactHits.length === 1) {
    const { tenantId, ...byExact } = exactHits[0];
    return byExact;
  }

  // 3. A fragment. Short ones are refused outright — two characters would
  //    match half the table and the "ambiguous" error would be useless.
  if (raw.length < 4) {
    throw new AppError(
      `"${raw}" is too short to identify a ${label}. Use the full email, user id, or at least four characters.`,
      400,
      'USER_REF_TOO_SHORT',
    );
  }

  const part = new RegExp(escapeRx(raw), 'i');
  // Capped at 6: the only question is "exactly one or more than one", and
  // scanning the whole table to count them answers nothing extra.
  const matches = await User.find({ $or: [{ email: part }, { userUid: part }] })
    .select(select).limit(6).lean();

  if (matches.length === 1) return matches[0];

  if (matches.length === 0) {
    throw new AppError(`No ${label} matches "${raw}"`, 404, 'USER_NOT_FOUND');
  }

  // Say WHO it could be, so the admin can pick — but never pick for them.
  throw new AppError(
    `"${raw}" matches ${matches.length >= 6 ? '6 or more' : matches.length} users ` +
    `(${matches.slice(0, 3).map((u) => u.email || u.userUid).join(', ')}…). Be more specific.`,
    409,
    'USER_REF_AMBIGUOUS',
    { matches: matches.slice(0, 5).map((u) => ({ id: String(u._id), email: u.email, userUid: u.userUid })) },
  );
}

module.exports = { resolveUserRef, isObjectId };
