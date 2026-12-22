const mongoose = require('mongoose');
const tenantScope = require('./plugins/tenantScope');
const { ROLES, KYC_STATUS } = require('../config/constants');
const brokerAccess = require('../services/broker/brokerAccess.service');

const userSchema = new mongoose.Schema(
  {
    // Unique PER BROKER — the same person may hold an account at two brokers
    // (index below: { email, tenantId }). Email leads that index, so lookups
    // by email alone still use it.
    email: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
    },
    // Stored as the normalised E.164-ish form ("+919876543210"). Unique per
    // broker among filled-in phones (index below), so many users can leave
    // it blank. App-level check in authController catches it earlier with a
    // friendlier error; the index is the safety net for races / direct writes.
    phone: { type: String },

    // Country (ISO name or code). Optional — populated at registration/KYC
    // when available; surfaced as an optional column in the admin user table.
    country: { type: String, default: null },

    // ─── Permanent public User ID (additive, immutable) ────────────────
    // Human-readable, platform-unique handle shown in the user's profile
    // and throughout the admin system (e.g. "USR100245"). Generated exactly
    // once on creation by the pre-save hook below and never changed.
    // `sparse` so the unique index tolerates legacy docs in the brief window
    // before the backfill migration assigns them one. Read-only everywhere —
    // no controller ever overwrites it.
    userUid: { type: String, unique: true, sparse: true, index: true },

    passwordHash: { type: String, required: true },
    firstName: { type: String, default: '' },
    lastName: { type: String, default: '' },
    role: { type: String, enum: Object.values(ROLES), default: ROLES.USER },

    isActive: { type: Boolean, default: true },
    isEmailVerified: { type: Boolean, default: false },
    isPhoneVerified: { type: Boolean, default: false },

    // Multi-watchlist: remembers which watchlist the user last had open so
    // it re-opens automatically on next login. Null until they own a list.
    lastSelectedWatchlistId: { type: mongoose.Schema.Types.ObjectId, ref: 'Watchlist', default: null },

    // ─── Management hierarchy (additive, optional) ──────────────────────
    // Links a user (or a manager) up the SuperAdmin → Admin → Manager chain.
    // null = "Unassigned". Never read by the user-facing app — purely
    // internal management metadata. See config/hierarchy.js.
    adminId:    { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    managerId:  { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    assignedAt: { type: Date, default: null },

    // ─── Auto-provisioning / staff lifecycle (additive) ─────────────────
    // When the scalable auto-assignment engine runs out of capacity it spawns
    // ADMIN / MANAGER accounts on the fly. Those are flagged `autoCreated` and
    // start with `loginEnabled: false` — they hold users but CANNOT sign in
    // until a SuperAdmin "claims" them (sets real credentials + enables login).
    // `loginEnabled` defaults true so every existing/real account is unaffected.
    autoCreated:  { type: Boolean, default: false, index: true },
    loginEnabled: { type: Boolean, default: true },
    claimedAt:    { type: Date, default: null },
    claimedBy:    { type: String, default: null }, // SuperAdmin email/id who claimed it

    // 2FA
    twoFactorEnabled: { type: Boolean, default: false },
    twoFactorSecret: { type: String, default: null },
    // Hashed backup codes for 2FA recovery (doc §7.1). Each code single-use.
    twoFactorBackupCodes: [{ codeHash: String, usedAt: Date }],

    // Email verification (doc §7.1)
    emailVerificationToken: { type: String, default: null },
    emailVerificationExpiresAt: { type: Date, default: null },

    // KYC
    kycStatus: { type: String, enum: Object.values(KYC_STATUS), default: KYC_STATUS.NOT_SUBMITTED },
    kycDocuments: [
      {
        type: { type: String }, // 'ID', 'SELFIE', 'ADDRESS_PROOF'
        url: String,
        uploadedAt: { type: Date, default: Date.now },
      },
    ],
    kycReviewedAt: Date,
    kycReviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    kycRejectionReason: String,

    // Risk / Group
    userGroup: { type: String, default: 'DEFAULT' }, // VIP, NEW, PROFITABLE, SUSPICIOUS, DEFAULT
    riskOverride: {
      // Per-user routing override. When set, the orderRouter uses this
      // value instead of the global SystemSetting.routingMode.
      // null/empty = INHERIT (use the global mode).
      routingMode: { type: String, enum: ['INTERNAL_MATCHING', 'A_BOOK', 'B_BOOK', 'HYBRID', null], default: null },
      forceABook: { type: Boolean, default: false }, // @deprecated — use routingMode='A_BOOK' instead
      maxLeverage: { type: Number, default: null },
      maxPositionSize: { type: Number, default: null },
    },

    // ── Hierarchical limits (Super Admin → Admin → Manager → User) ──────
    // The maximum amounts this actor was GRANTED by their parent. Each is
    // validated server-side to never exceed the parent's own limit (set
    // time), and enforced at the relevant action point (create / deposit /
    // order / etc.). `null` = no limit (unlimited) — so every pre-existing
    // user keeps working exactly as before. Counts are subtree quotas for
    // admins/managers; money/leverage/position caps apply per user.
    hierarchyLimits: {
      maxUsers:                 { type: Number, default: null },
      maxManagers:              { type: Number, default: null },
      maxTradingAccounts:       { type: Number, default: null },
      maxDepositLimit:          { type: Number, default: null }, // USD, per-request ceiling
      maxWithdrawalLimit:       { type: Number, default: null }, // USD, per-request ceiling
      maxLeverage:              { type: Number, default: null },
      maxCreditAllocation:      { type: Number, default: null }, // USD
      maxBonusAllocation:       { type: Number, default: null }, // USD
      maxOpenPositions:         { type: Number, default: null },
      maxExposure:              { type: Number, default: null }, // USD notional
      maxReferralCommission:    { type: Number, default: null }, // %
      maxCopyTradingCommission: { type: Number, default: null }, // %
      updatedAt:                { type: Date, default: null },
      updatedBy:                { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    },
    // Symbol-level block list (doc §9, per-user permissions). When non-empty,
    // orders on these symbols are rejected at the router with
    // INSTRUMENT_BLOCKED. Used to keep specific users out of high-risk
    // instruments without blocking them globally.
    blockedInstruments: { type: [String], default: [] },

    // Broker Terminal (connect your own broker and trade through it).
    // null  = INHERIT the platform default (SystemSetting
    //         'brokers.clientAccessDefault'), which is how every account starts
    // true  = always allowed, even if the default is off
    // false = always blocked, even if the default is on
    // Resolved into `brokerTerminalEnabled` by toSafeJSON below; enforced by
    // middleware/brokerAccess.js on every /api/broker route.
    brokerAccess: { type: Boolean, default: null },

    // WHICH brokers this client may connect, once they have terminal access.
    // EMPTY = every broker in the catalogue. A non-empty list is an allow-list:
    // only these codes are offered and only these can be connected.
    //
    // Empty-means-all (rather than storing all 40 codes) is deliberate: a
    // broker registered later is then automatically available to everyone who
    // was never restricted, instead of silently missing for the whole user base.
    brokerAllowlist: { type: [String], default: [] },

    // Which currency this user wants monetary values RENDERED in. Display only
    // — the account stays in its baseCurrency (USD) and every trading, margin
    // and P&L calculation is untouched by this. Stored server-side so the
    // choice follows the user across devices rather than living in one
    // browser's localStorage.
    preferredDisplayCurrency: { type: String, default: 'USD', uppercase: true, trim: true },

    // Referrals
    referralCode: { type: String, unique: true, sparse: true },
    referredBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },

    // Partner / Referral program — MONTHLY VOLUME-BASED tier engine.
    // The tier is recomputed on the 1st of each month from the PREVIOUS
    // calendar month's referral trading volume and stays fixed for the
    // whole current month. The computed snapshot lives in the fields
    // below (refreshed by a monthly cron + lazily on read):
    //   partnerTier            — current tier name (BRONZE…ELITE)
    //   partnerTierPercent     — revenue-share % for that tier
    //   partnerTierMonth       — 'YYYY-MM' the snapshot applies to
    //   partnerPrevMonthVolume — previous-month referral volume used (USD)
    // Admin can PIN a tier (`partnerLevelLocked: true` + `partnerLevel`)
    // to override the auto-calculation. `partnerBlocked` excludes the user
    // from earning commissions WITHOUT touching `isActive` (login gate).
    partnerLevel:       { type: String, default: null },   // manual pin: 'BRONZE'|'SILVER'|'GOLD'|'PLATINUM'|'ELITE'
    partnerLevelLocked: { type: Boolean, default: false },
    partnerBlocked:     { type: Boolean, default: false, index: true },
    partnerTier:            { type: String, default: null },
    partnerTierPercent:     { type: Number, default: 0 },
    partnerTierMonth:       { type: String, default: null },
    partnerPrevMonthVolume: { type: Number, default: 0 },

    // ─── Financial Department tree ──────────────────────────────────────
    // Parallel to the trading hierarchy (adminId/managerId). A finance staff
    // member's direct superior in the finance tree:
    //   DEPOSIT/WITHDRAWAL/AUDIT_MANAGER → their FINANCIAL_ADMIN
    // Used to scope queues ("manager sees their team") and team workload.
    // NOTE: deposit/withdrawal REQUESTS are auto-distributed by workload and
    // are NOT tied to user-account ownership.
    financeParentId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },

    // ─── Manager Access Control (Super-Admin controlled) ────────────────
    // Per-module permission overrides for a MANAGER (key → boolean). Merged
    // with config defaults at read time (see config/managerPermissions).
    // Empty = use defaults. Changes apply on the manager's next /auth/me.
    managerPermissions: { type: Map, of: Boolean, default: undefined },
    // ─── Admin Access Control (Super-Admin controlled) ──────────────────
    // Per-module permission overrides for an ADMIN (key → boolean). Admins have
    // NO fixed access — the Super Admin decides. Unset keys default to GRANT
    // (see config/adminPermissions) so existing admins keep working until
    // restricted. Changes apply on the admin's next /auth/me.
    adminPermissions: { type: Map, of: Boolean, default: undefined },
    // Master switch — when false a MANAGER cannot log in (account disabled)
    // without touching the global `isActive` flag.
    managerAccessEnabled: { type: Boolean, default: true },

    // ─── Admin-controlled leverage override ─────────────────────────
    // The effective leverage cap for this user follows this precedence:
    //   1. customLeverage (set by admin) — overrides everything below
    //   2. The user's active plan's `limits.defaultLeverage`
    //   3. Hardcoded fallback (100×)
    // When admin clears the override (customLeverage = null), the
    // leverage automatically returns to the plan default.
    customLeverage: { type: Number, default: null, min: 1, max: 1000 },
    leverageOverride: {
      by:     { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
      at:     { type: Date, default: null },
      reason: { type: String, default: null },
      // Optional auto-expiry — for temporary overrides. Null = permanent.
      expiresAt: { type: Date, default: null },
    },

    // Credentials issued by the desk (a Manager / Admin opened the client or
    // reset its password): the client must choose their own password before
    // anything else. While true, middleware/auth.authenticate refuses every
    // API call but /auth/me, /auth/change-password and /auth/logout with 403
    // PASSWORD_CHANGE_REQUIRED. Cleared by a successful change-password (or a
    // self-service reset). Never set for self-registered users.
    mustChangePassword: { type: Boolean, default: false },

    // Sessions
    refreshTokens: [{ token: String, deviceInfo: String, createdAt: { type: Date, default: Date.now } }],

    // FCM device tokens for push notifications
    pushTokens: [
      {
        token: String,
        platform: String, // 'ios' | 'android' | 'web'
        registeredAt: { type: Date, default: Date.now },
      },
    ],

    lastLoginAt: Date,
    lastLoginIp: String,

    // Audit / compliance flag raised by the Audit Manager. Read by the audit
    // dashboard + surfaced on user inspection. Does NOT block login/trading on
    // its own (that's a separate freeze request → admin action).
    auditFlag: {
      flagged: { type: Boolean, default: false, index: true },
      reason: String,
      category: String,            // e.g. MULTI_ACCOUNT, WASH_TRADING, BONUS_ABUSE, PNL_ANOMALY, KYC, OTHER
      flaggedByEmail: String,
      flaggedAt: Date,
    },
  },
  { timestamps: true }
);

// Indexes to keep hierarchy queries fast at scale (100k+ users). email is
// already unique-indexed; role/createdAt + the adminId/managerId field
// indexes above cover the assignment/workload/list query patterns.
// Email and phone are unique per broker. These replace the old platform-wide
// unique `email_1` / `phone_1`, which scripts/migrate-default-tenant.js
// --indexes drops once every user carries a tenantId — until then the old
// indexes keep uniqueness platform-wide, which is the safe side.
userSchema.index({ email: 1, tenantId: 1 }, { unique: true });
// Filled-in phones only: register stores '' when none is given.
userSchema.index({ phone: 1, tenantId: 1 }, { unique: true, partialFilterExpression: { phone: { $gt: '' } } });
userSchema.index({ role: 1 });
userSchema.index({ createdAt: -1 });
userSchema.index({ adminId: 1, managerId: 1 });

// Assign a permanent public User ID exactly once, on first save. Guarded by
// `isNew && !userUid` so it costs one atomic counter read per new account and
// is a no-op on every subsequent update — the id can never change. Covers all
// creation paths (registration, admin/manager creation, scripts) without
// touching any call site.
userSchema.pre('save', async function (next) {
  if (this.isNew && !this.userUid) {
    try {
      const { nextUserUid } = require('../utils/userUid');
      this.userUid = await nextUserUid();
    } catch (err) {
      return next(err);
    }
  }
  next();
});

userSchema.methods.toSafeJSON = function () {
  const obj = this.toObject();
  delete obj.passwordHash;
  delete obj.twoFactorSecret;
  delete obj.refreshTokens;
  // The RESOLVED Broker Terminal answer (override, else the platform default),
  // alongside the raw override. The client renders its nav from this and never
  // has to know a default exists; admin screens still read `brokerAccess` to
  // tell "inherit" apart from an explicit allow/block.
  obj.brokerTerminalEnabled = brokerAccess.resolveSync(obj.brokerAccess);
  return obj;
};

// Tenant ownership: tenantId, stamping and (when enforced) read scoping.
userSchema.plugin(tenantScope, { owner: [], indexes: [{ createdAt: -1 }, { role: 1 }] });

module.exports = mongoose.model('User', userSchema);
