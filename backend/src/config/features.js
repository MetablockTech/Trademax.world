/**
 * Platform-wide product switches — whole modules the owner has turned OFF.
 *
 * Different from a broker's own switches (Tenant.features + middleware/
 * tenantFeature): those let one white-label broker hide a module the platform
 * offers. These decide whether the platform offers the module AT ALL. While a
 * switch here is off the module is not reachable and nothing of it runs:
 *
 *   COPY_TRADING     /api/copy-trading and /api/admin/copy-trading are not
 *                    mounted (they 404 like any unknown route), and the trade
 *                    hooks in services/copyTradingService (mirror an open /
 *                    close / SL-TP change to followers, performance fees)
 *                    return at once — a normal trade is untouched.
 *   PARTNER_PROGRAM  The Partner / IB (referral) program: /api/partner, the
 *                    admin partner + referral endpoints and the affiliate
 *                    summary are not mounted; registration ignores a
 *                    referral code (no user is attached to a partner); no
 *                    first-deposit referral bonus, no revenue share / L2-L3
 *                    commission on closes, no payout batch, no monthly tier
 *                    recalculation. Referral codes already on users stay.
 *
 * Both default to OFF. The code behind them is kept so either can come back:
 * set COPY_TRADING_ENABLED=true / PARTNER_PROGRAM_ENABLED=true in the
 * environment and restart. (Mobile and admin removed their screens — bringing a
 * module back also means restoring those from the backup.)
 */
const on = (name) => String(process.env[name] || '').trim().toLowerCase() === 'true';

const FEATURES = Object.freeze({
  COPY_TRADING: on('COPY_TRADING_ENABLED'),
  PARTNER_PROGRAM: on('PARTNER_PROGRAM_ENABLED'),
});

module.exports = FEATURES;
