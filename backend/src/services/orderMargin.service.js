/**
 * Releasing the margin an order reserved, when that order ends without filling.
 *
 * WHY this exists: `lockMargin` runs at order creation, but the rejection paths
 * live far away — inside the matching engine, the broker execution service and
 * the background worker — and none of them released it. A rejected order
 * therefore left its margin locked forever: the user saw funds held with
 * nothing in the Pending tab to explain it, and every retry leaked a bit more.
 *
 * Deliberately ONE function rather than a line at each of the nine rejection
 * sites, because "remember to also release the margin" is exactly the kind of
 * thing that gets missed the tenth time.
 */
const { add, sub, mul, div, gt } = require('../utils/decimal');

/**
 * Release the margin still held for the UNFILLED part of an order.
 *
 * Safe to call more than once and safe to call on an order that never locked
 * anything — both are no-ops. Never throws: a failure to release must not turn
 * a rejected order into a failed request, it just leaves the money for the
 * reconciliation sweep to find (scripts/audit-locked-margin.js).
 *
 * @param {object} order  a mongoose Order document
 * @param {string} [reason]
 * @returns {Promise<string>} the amount released ('0' when nothing was)
 */
async function releaseUnfilledMargin(order, reason = 'Order did not fill') {
  try {
    if (!order || order.marginReleased) return '0';
    const locked = order.lockedMargin || '0';
    if (!gt(locked, '0')) return '0';

    // Only the part that never filled. A partially filled order keeps the
    // margin backing the position it actually opened.
    const rawRemaining = sub(order.quantity, order.filledQuantity || '0');
    const remaining = gt(rawRemaining, '0') ? rawRemaining : '0';
    if (!gt(remaining, '0')) {
      order.marginReleased = true;
      await order.save();
      return '0';
    }
    const releaseAmt = div(mul(locked, remaining), order.quantity);
    if (!gt(releaseAmt, '0')) return '0';

    const TradingAccount = require('../models/TradingAccount');
    const walletService = require('./walletService');
    const account = await TradingAccount.findById(order.accountId).select('baseCurrency').lean();

    await walletService.releaseMargin({
      userId: order.userId,
      accountId: order.accountId,
      currency: (account && account.baseCurrency) || 'USD',
      amount: releaseAmt,
      orderId: order._id,
      note: `${reason} — released ${releaseAmt} for unfilled ${remaining}`,
    });

    // Flag AFTER the release, so a crash in between leaves the order eligible
    // for another attempt rather than marked done with the money still held.
    order.marginReleased = true;
    await order.save();
    return releaseAmt;
  } catch (e) {
    console.error('[orderMargin] release failed for order', String(order && order._id), e.message);
    return '0';
  }
}

module.exports = { releaseUnfilledMargin };
