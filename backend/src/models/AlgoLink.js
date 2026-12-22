const mongoose = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

/**
 * One Algorooms connection: this user's trading account, handed to Algorooms
 * through an SSO exchange, usable until it expires or the user revokes it.
 *
 * The ALGO access token names this row (linkId + jti); middleware/auth loads
 * it on every request, so deleting or revoking the row stops the strategy
 * engine instantly even though the token itself is long-lived.
 *
 * `ssoJti` is unique: the SSO token is single use, and a replayed exchange
 * fails on the index rather than minting a second credential.
 */
const algoLinkSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    accountId: { type: mongoose.Schema.Types.ObjectId, ref: 'TradingAccount', required: true, index: true },
    provider: { type: String, default: 'ALGOROOM' },
    ssoJti: { type: String, required: true, unique: true },
    tokenJti: { type: String, required: true, unique: true },
    symbol: { type: String, default: null },
    expiresAt: { type: Date, required: true, index: true },
    revokedAt: { type: Date, default: null },
    lastUsedAt: { type: Date, default: null },
    createdFromIp: { type: String, default: null },
    exchangedFromIp: { type: String, default: null },
  },
  { timestamps: true }
);

algoLinkSchema.index({ userId: 1, revokedAt: 1 });

algoLinkSchema.methods.isActive = function isActive(now = new Date()) {
  return !this.revokedAt && this.expiresAt > now;
};

algoLinkSchema.plugin(tenantScope);

module.exports = mongoose.model('AlgoLink', algoLinkSchema);
