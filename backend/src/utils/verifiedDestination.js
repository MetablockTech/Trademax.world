/**
 * The verified-destination gate, in one place.
 *
 * Money may only go to a destination this user registered and had verified.
 * Everything a request body carries (upiId, bankAccountNumber, cryptoAddress,
 * …) is chosen by whoever can call the endpoint, so honouring it means the
 * account holder's verification never enters into it. The destination is
 * RESOLVED from the database and the body's own destination fields are
 * discarded, not merged — merging would let a caller override one field of an
 * otherwise-verified row.
 *
 * Extracted because the trading-wallet withdrawal enforced this and the Main
 * and Bonus wallet withdrawals did not: both took free-text UPI / bank /
 * crypto details straight off the body. A user refused an unverified
 * destination on their trading wallet could move the balance to the Main
 * Wallet and withdraw it anywhere they liked. Three endpoints, one rule — so
 * the rule lives here rather than in three copies that drift.
 */
const { AppError } = require('./errors');

/**
 * @param {object} p
 * @param {string} p.userId
 * @param {string} [p.withdrawalMethodId]  the saved method the caller chose
 * @returns {Promise<object|null>} the verified method, or null when the
 *   requirement is explicitly switched off
 * @throws {AppError} 404 WITHDRAWAL_METHOD_NOT_FOUND
 * @throws {AppError} 403 WITHDRAWAL_METHOD_NOT_VERIFIED
 * @throws {AppError} 400 WITHDRAWAL_METHOD_REQUIRED
 */
async function resolveVerifiedMethod({ userId, withdrawalMethodId }) {
  const WithdrawalMethod = require('../models/WithdrawalMethod');

  // Checked in this order so the failure a caller sees never reveals whether
  // someone else's method id exists: a foreign id and a missing id are the
  // same 404.
  if (withdrawalMethodId) {
    const wmDoc = await WithdrawalMethod.findOne({ _id: withdrawalMethodId, userId });
    if (!wmDoc) throw new AppError('Withdrawal method not found', 404, 'WITHDRAWAL_METHOD_NOT_FOUND');
    if (!wmDoc.isUsable()) {
      throw new AppError(
        wmDoc.status === 'PENDING'
          ? 'This withdrawal method is still awaiting verification.'
          : `This withdrawal method is ${String(wmDoc.status).toLowerCase()} and cannot be used.`,
        403,
        'WITHDRAWAL_METHOD_NOT_VERIFIED',
      );
    }
    return wmDoc;
  }

  // Default ON. The escape hatch exists only so an operator can stage the
  // rollout after users have had a chance to register methods; leaving it off
  // restores the arbitrary-destination hole, so it is opt-out, loud, and
  // should not survive past migration.
  if (String(process.env.REQUIRE_VERIFIED_WITHDRAWAL_METHOD || 'true') !== 'false') {
    throw new AppError(
      'Select a saved, verified withdrawal method. Add one under Wallet → Withdrawal Methods.',
      400,
      'WITHDRAWAL_METHOD_REQUIRED',
    );
  }

  return null;
}

/**
 * The gate plus the destination it resolves to.
 *
 * `legacyDestination` is used ONLY when the requirement is switched off, so
 * an operator mid-rollout keeps a working endpoint. When a verified method is
 * present its snapshot wins outright.
 *
 * @returns {Promise<{wmDoc, method, dest, destSummary}>}
 */
async function resolveDestination({ userId, withdrawalMethodId, legacyMethod, legacyDestination }) {
  const wmDoc = await resolveVerifiedMethod({ userId, withdrawalMethodId });

  if (wmDoc) {
    return {
      wmDoc,
      // The rail, not the storage type: a CUSTOM row pays out on its methodKey.
      method: wmDoc.rail(),
      dest: wmDoc.destinationSnapshot(),
      destSummary: `${wmDoc.label || wmDoc.masked()} (verified)`,
    };
  }

  return {
    wmDoc: null,
    method: legacyMethod,
    dest: legacyDestination,
    destSummary: null,
  };
}

module.exports = { resolveVerifiedMethod, resolveDestination };
