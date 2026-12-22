const mongoose = require('mongoose');

/**
 * A tenant — one broker on the white-label platform.
 *
 * "Broker" in the UI, "tenant" in code: "broker" already means the trader's
 * own external broker here (/api/broker, BrokerConnection, User.brokerAccess,
 * the admin's "Broker Access" page), and the two must never be confused in
 * a query.
 *
 * Every user-owned record carries the tenantId of the broker it belongs to
 * (models/plugins/tenantScope). The platform's own users — everyone who
 * existed before tenancy — belong to the DEFAULT tenant (`isDefault: true`),
 * which the SUPER_ADMIN runs exactly as before.
 *
 * Phase 1 holds identity, domains and limits. Branding, money and execution
 * settings are read from here by later phases.
 */

const MARKETS = Object.freeze(['FOREX', 'CRYPTO', 'STOCK', 'INDEX', 'COMMODITY']);
const TRADING_MODES = Object.freeze(['B_BOOK', 'A_BOOK', 'HYBRID']);
// The switches a broker can turn off for its own clients (unset = on). The
// server enforces them (middleware/tenantFeature); clients only hide.
const FEATURES = Object.freeze(['wallet', 'usdt', 'referral', 'copyTrading', 'kyc', 'supportTickets', 'mobileApp', 'notifications', 'algo']);

/** 'WWW.Abc-Trading.com:443.' → 'www.abc-trading.com' — how a Host header is matched. */
const normaliseHost = (host) =>
  String(host || '').trim().toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');

const tenantSchema = new mongoose.Schema(
  {
    code: { type: String, required: true, unique: true, uppercase: true, trim: true, match: /^[A-Z0-9_]{2,32}$/ },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    status: { type: String, enum: ['ACTIVE', 'SUSPENDED'], default: 'ACTIVE', index: true },
    // The platform's own tenant: every pre-tenancy record, and any host no
    // tenant claims. Exactly one (partial unique index below).
    isDefault: { type: Boolean, default: false },
    // Host names this tenant answers on, normalised (see normaliseHost).
    domains: { type: [String], default: [], set: (list) => [...new Set((list || []).map(normaliseHost).filter(Boolean))] },
    // The broker's owner — a BROKER_ADMIN (Phase 2). Null for DEFAULT.
    ownerUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    support: {
      email: { type: String, trim: true, lowercase: true, default: '' },
      phone: { type: String, trim: true, default: '' },
    },
    branding: {
      logoUrl: { type: String, default: '' },
      faviconUrl: { type: String, default: '' },
      primaryColor: { type: String, default: '' },
      secondaryColor: { type: String, default: '' },
    },
    tradingMode: { type: String, enum: TRADING_MODES, default: 'B_BOOK' },
    enabledMarkets: { type: [String], enum: MARKETS, default: () => [...MARKETS] },
    // Feature switches (wallet, usdt, referral, copyTrading, kyc, …); unset = on.
    features: { type: Map, of: Boolean, default: undefined },
    // Set by the SUPER_ADMIN when the broker is created; null = no limit.
    limits: {
      maxAdmins: { type: Number, default: null },
      maxManagers: { type: Number, default: null },
      maxUsers: { type: Number, default: null },
    },
  },
  { timestamps: true }
);

// One host, one tenant. Partial, so tenants with no domain yet don't collide.
tenantSchema.index({ domains: 1 }, { unique: true, partialFilterExpression: { 'domains.0': { $exists: true } } });
// Exactly one default tenant.
tenantSchema.index({ isDefault: 1 }, { unique: true, partialFilterExpression: { isDefault: true } });

const Tenant = mongoose.model('Tenant', tenantSchema);

module.exports = Tenant;
module.exports.MARKETS = MARKETS;
module.exports.TRADING_MODES = TRADING_MODES;
module.exports.FEATURES = FEATURES;
module.exports.normaliseHost = normaliseHost;
