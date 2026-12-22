/**
 * In-memory cached accessor for SystemSetting docs.
 *
 * Why cache: every order placement reads `routingMode`. A round-trip to
 * Mongo on every order would add ~5-10ms to the hot path. We refresh
 * the cache lazily (60s TTL) and immediately on any setSetting() write.
 *
 * Keys + their meaning are documented in models/SystemSetting.js.
 */
const SystemSetting = require('../models/SystemSetting');

const TTL_MS = Number(process.env.SETTINGS_CACHE_TTL_MS) || 60_000;

// Defaults applied when the DB row is missing — keeps the platform safe
// on a fresh install before admin has touched the Settings page.
const DEFAULTS = {
  routingMode: 'B_BOOK',
  defaultLpProvider: 'NONE',
  // Auto Add Instruments. ON: an instrument sync may CREATE instruments it
  // finds in the source feed. OFF: the same syncs still UPDATE instruments we
  // already carry (tokens roll, expiries move — that has to keep working), but
  // they create nothing new. Turning it back on and re-running a sync adds
  // whatever was missed; the syncs upsert on `symbol`, so nothing duplicates.
  'instruments.autoAdd': true,
  // Does a client get the Broker Terminal at all? This is the DEFAULT; a user
  // with User.brokerAccess set to true/false overrides it, null inherits.
  // Managed from Admin → Brokers (services/broker/brokerAccess.service).
  'brokers.clientAccessDefault': true,
  // ── Public footer (CMS-driven multi-column footer) ──
  // Brand + address + socials + copyright shown alongside the column links.
  // Edited from Admin → CMS Pages → Footer Settings.
  'footer.config': {
    brand: 'TradeMaxPro',
    // Brand logo image URL (blank → letter mark). The platform's default is
    // its own logo, served by the backend (server.js → /brand); a broker
    // starts blank (TENANT_DEFAULTS below).
    logoUrl: '/brand/trademaxpro-icon.png',
    // Brand colours, '#RRGGBB' or '' (= the default palette). The admin
    // console and the mobile app re-tint from them at runtime. A blank one
    // falls back to Tenant.branding — see services/brandColors.
    primaryColor: '',
    secondaryColor: '', // the accent
    tagline: '',
    address: '',
    copyright: '', // empty → "© <year> · <brand> · All rights reserved"
    // Dummy '#' so the icons render out-of-the-box; admin swaps in real URLs.
    socials: {
      facebook: '#', twitter: '#', youtube: '#', linkedin: '#',
      instagram: '#', whatsapp: '#', telegram: '#', skype: '#',
    },
    // Extra links beyond the built-in 8 — each with its own uploaded icon.
    // [{ label, url, icon (data URL / image URL) }]
    customSocials: [],
  },
  // Max number of top-level platform admins (Hierarchy → Admins). Super-admin
  // editable; falls back to the hard cap in config/hierarchy.js when unset.
  'hierarchy.maxAdmins': 4,
  // Manager Access Control: when true, an Admin may edit the permissions of
  // managers under them. When false, only the Super Admin can.
  'manager.allowAdminManagePerms': false,
  // ── Help/Support chat file-upload limits (Super-Admin configurable) ──
  // Applied immediately (no redeploy). Per-role overrides where a 0 means
  // "inherit the global value". Executable/unsafe extensions are blocked in
  // code regardless of these settings (see chatService BLOCKED_EXTENSIONS).
  'chat.upload.enabled':    true,
  'chat.upload.maxFileMB':  5,    // max size per file (MB) — the only size limit
  'chat.upload.maxTotalMB': 0,    // 0 = unlimited total per message
  'chat.upload.maxFiles':   0,    // 0 = unlimited file count per message
  'chat.upload.allowedExtensions': [], // empty = any type (executables still blocked)
  'chat.upload.roles': {
    USER:    { enabled: true, maxFileMB: 0, maxTotalMB: 0, maxFiles: 0 },
    MANAGER: { enabled: true, maxFileMB: 0, maxTotalMB: 0, maxFiles: 0 },
    ADMIN:   { enabled: true, maxFileMB: 0, maxTotalMB: 0, maxFiles: 0 },
  },
  // Peer-to-peer wallet transfers (Wallet → Transfer Funds → Another User).
  // Keep keys flat (dotted strings as Mongo doc keys) so adding more
  // transfer knobs later is a single-row insert each.
  'userTransfer.enabled':    true,
  'userTransfer.min':        '1',
  'userTransfer.max':        '0',   // 0 = no upper cap
  'userTransfer.feePercent': '0',
  // Partner / Referral program. Bonuses + revenue share credit the user's
  // Subscription Wallet (see partnerService). Tiers are computed from
  // active referral count (active = referee made a qualifying first
  // deposit ≥ `minDeposit`). Each tier carries the L1 revenue-share %.
  //
  // `tiers` is stored as a JSON array so the admin can edit the
  // thresholds inline without a schema migration. Tier with maxActive=0
  // means "no upper bound" (Diamond). Tiers must be sorted ascending
  // by `minActive`.
  'partner.enabled':      true,
  'partner.bonusAmount':  '10',     // instant credit on referee's first qualifying deposit
  'partner.minDeposit':   '50',     // deposit threshold that "activates" a referee
  'partner.bonusCurrency': 'USD',   // currency recorded for the first-deposit bonus
  'partner.tiers': [
    { name: 'BRONZE',  minActive:   1, maxActive:  20, percent: '10' },
    { name: 'SILVER',  minActive:  21, maxActive:  50, percent: '15' },
    { name: 'GOLD',    minActive:  51, maxActive: 200, percent: '20' },
    { name: 'DIAMOND', minActive: 201, maxActive:   0, percent: '25' },
  ],
  // Volume-based tiers (USD notional of TOTAL referral trading volume) that
  // drive the partner LEVEL + revenue-share % shown on the partner dashboard.
  // Admin-configurable. `minVolume` is the floor to enter the tier; tiers must
  // be sorted ascending. Independent of the count-based `partner.tiers` above.
  'partner.volumeTiers': [
    { name: 'BRONZE',   minVolume: 0,         percent: '10' },
    { name: 'SILVER',   minVolume: 100000,    percent: '15' },
    { name: 'GOLD',     minVolume: 500000,    percent: '20' },
    { name: 'PLATINUM', minVolume: 2000000,   percent: '25' },
    { name: 'ELITE',    minVolume: 10000000,  percent: '30' },
  ],
  // Copy-trading Master Earnings (performance fee). When a copied trade
  // closes IN PROFIT, the master earns `feePercent` of the follower's
  // realized profit, credited to the master's Bonus Wallet (USD). Losses
  // and breakeven never generate a fee. Per-master override lives on
  // TraderProfile.performanceFeePercent; the default below applies when a
  // master hasn't set their own. Every applied fee is clamped to [min,max].
  'copyTrading.enabled':              true,  // master kill-switch for the whole fee system
  'copyTrading.defaultPerformanceFee': 20,   // percent, used when master has no override
  'copyTrading.minFee':                0,    // percent floor
  'copyTrading.maxFee':                50,   // percent ceiling

  // ── Deposit payment details (where clients SEND money) ──
  // Admin-configured per method, shown to the client in the "Add funds" modal
  // so they know exactly which UPI / bank / wallet to pay. Pure display config;
  // the deposit still goes through manual admin verification. Blank fields are
  // hidden in the UI. Edited from Admin → Payments → Deposit details.
  //
  // `withdrawalFields` (Admin → Payments → Withdrawal details) is what a payout
  // destination on the rail must contain. Absent / empty: UPI, BANK and CRYPTO
  // keep their built-in form and every other rail asks for one generic
  // "Account / address" — see utils/paymentMethods.
  // `qr` (UPI / CRYPTO) is an optional scan-to-pay image stored as a data URL.
  //
  // Each method carries TWO visibility flags, because money in and money out
  // are separate decisions. `enabled` governs the deposit picker;
  // `withdrawalEnabled` governs the withdrawal one. An admin who stops
  // accepting crypto deposits has not thereby refused to pay anyone out, and
  // a payout rail closed by a deposit setting is how a withdrawal gets stuck
  // with no way to say why. Absent means enabled, so nothing changes for a
  // settings document written before this existed.
  'deposit.paymentDetails': {
    UPI:      { upiId: '', payeeName: '', note: '', qr: '' },
    BANK:     { accountName: '', accountNumber: '', ifsc: '', bankName: '', note: '' },
    CRYPTO:   { address: '', network: 'TRC20', note: '', qr: '' },
    SKRILL:   { email: '', note: '' },
    NETELLER: { email: '', note: '' },
  },

  // Subscription billing. Plans bill from the MAIN WALLET only by default.
  // The Bonus Wallet is NEVER a billing source (enforced in code). When this
  // is true, the Trading Wallet is used as a SECONDARY source if the Main
  // Wallet can't cover the charge.
  'subscription.allowTradingWallet':  false,

  // Broker house rules (services/tradingRules.service). Empty = nothing saved:
  // every rule then runs at tradingRules.service DEFAULTS (the client spec's
  // values, all on) until the broker saves its own.
  'tradingRules.config': {},
};

// ── Per-broker settings ──────────────────────────────────────────────
// A white-label broker (tenant) reads and writes its OWN copy of these
// (models/TenantSetting); the platform — the DEFAULT tenant — keeps using
// SystemSetting exactly as before. A broker with no value of its own gets
// the code default (TENANT_DEFAULTS, else DEFAULTS), never the platform's
// stored value: a broker's clients must not see the platform's address, nor
// be told to pay into the platform's bank account.
//
// Which broker: the request's (context/tenantContext) unless opts.tenantId
// says otherwise. Everything not listed here is platform-wide — routing, LP,
// instrument sync, the broker-terminal default — and a broker cannot write it.
const TENANT_KEYS = new Set([
  'footer.config', 'economic.config', 'kb.config', 'app.download.config', 'service.times',
  'deposit.paymentDetails',
  'partner.enabled', 'partner.bonusAmount', 'partner.minDeposit', 'partner.bonusCurrency',
  'partner.tiers', 'partner.volumeTiers',
  'userTransfer.enabled', 'userTransfer.min', 'userTransfer.max', 'userTransfer.feePercent',
  'copyTrading.enabled', 'copyTrading.defaultPerformanceFee', 'copyTrading.minFee', 'copyTrading.maxFee',
  'chat.upload.enabled', 'chat.upload.maxFileMB', 'chat.upload.maxTotalMB', 'chat.upload.maxFiles',
  'chat.upload.allowedExtensions', 'chat.upload.roles',
  'manager.allowAdminManagePerms', 'hierarchy.maxAdmins', 'hierarchy.preferredManagerId',
  'subscription.allowTradingWallet',
  'tradingRules.config',
  // Phase 5: each broker runs its own book — B-book by default (DEFAULTS);
  // A-book / Hybrid only with its own LP account (services/tenantLp).
  'routingMode', 'defaultLpProvider',
]);

// Where a code default carries the platform's own identity, a broker starts blank.
const TENANT_DEFAULTS = {
  'footer.config': {
    brand: '', logoUrl: '', primaryColor: '', secondaryColor: '',
    tagline: '', address: '', copyright: '', socials: {}, customSocials: [],
  },
};

const isTenantKey = (key) => TENANT_KEYS.has(key);

const _cache = new Map(); // key (or "tenantId|key") -> { value, expiresAt }

const _readDb = async (key) => {
  const doc = await SystemSetting.findOne({ key }).lean();
  return doc?.value;
};

// Lazy: tenantService → models → plugins; settings are read at boot too.
const _tenantDeps = () => ({
  tenantService: require('./tenantService'),
  TenantSetting: require('../models/TenantSetting'),
  ctx: require('../context/tenantContext'),
});

/** The broker whose copy applies — null for the platform (DEFAULT) or no broker. */
async function _brokerFor(opts) {
  const { tenantService, ctx } = _tenantDeps();
  const id = opts && opts.tenantId !== undefined ? opts.tenantId : ctx.currentTenantId();
  if (!id) return null;
  const def = await tenantService.defaultTenant();
  return def && String(id) === def.id ? null : String(id);
}

const _tenantDefault = (key) => (key in TENANT_DEFAULTS ? TENANT_DEFAULTS[key] : DEFAULTS[key]);

/**
 * Read a setting. Falls back to DEFAULTS if not set in DB.
 * Cached for TTL_MS. Reads are non-blocking — first read may take a
 * round-trip; subsequent reads in the window are O(1).
 * A per-broker key in a broker's context reads that broker's copy.
 */
const getSetting = async (key, opts = {}) => {
  if (isTenantKey(key)) {
    const broker = await _brokerFor(opts);
    if (broker) {
      const ck = `${broker}|${key}`;
      const hit = _cache.get(ck);
      if (hit && hit.expiresAt > Date.now()) return hit.value;
      const doc = await _tenantDeps().TenantSetting.findOne({ tenantId: broker, key }).lean();
      const value = doc && doc.value !== undefined ? doc.value : _tenantDefault(key);
      _cache.set(ck, { value, expiresAt: Date.now() + TTL_MS });
      return value;
    }
  }
  const cached = _cache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  const dbValue = await _readDb(key);
  const value = dbValue !== undefined ? dbValue : DEFAULTS[key];
  _cache.set(key, { value, expiresAt: Date.now() + TTL_MS });
  return value;
};

/**
 * Synchronous accessor — returns the cached value WITHOUT a DB round-
 * trip, or the default if not yet cached. Useful inside the hot order
 * path where we've already warmed the cache at boot. If you need
 * guaranteed-fresh, use getSetting() (async).
 */
const getSettingSync = (key) => {
  const cached = _cache.get(key);
  if (cached) return cached.value;
  return DEFAULTS[key];
};

/**
 * Upsert a setting + bust cache. Returns the persisted value.
 * In a broker's context a per-broker key writes that broker's copy, and a
 * platform-wide key is refused — a broker never changes what every broker gets.
 */
const setSetting = async (key, value, updatedBy = null, opts = {}) => {
  const broker = await _brokerFor(opts);
  if (broker) {
    if (!isTenantKey(key)) {
      const err = new Error(`'${key}' is a platform-wide setting`);
      err.statusCode = 403;
      err.code = 'PLATFORM_SETTING';
      throw err;
    }
    await _tenantDeps().TenantSetting.findOneAndUpdate(
      { tenantId: broker, key },
      { $set: { value, updatedBy } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    _cache.set(`${broker}|${key}`, { value, expiresAt: Date.now() + TTL_MS });
    return value;
  }
  await SystemSetting.findOneAndUpdate(
    { key },
    { $set: { value, updatedBy } },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
  _cache.set(key, { value, expiresAt: Date.now() + TTL_MS });
  return value;
};

/**
 * Bulk read — returns { routingMode, defaultLpProvider, ... } for the
 * admin settings UI to render. Includes defaults for unset keys.
 */
const getAllSettings = async (opts = {}) => {
  const docs = await SystemSetting.find().lean();
  const map = { ...DEFAULTS };
  for (const d of docs) map[d.key] = d.value;
  // Refresh cache while we're here.
  for (const [k, v] of Object.entries(map)) {
    _cache.set(k, { value: v, expiresAt: Date.now() + TTL_MS });
  }
  // A broker sees its own copy of the per-broker keys — or their defaults,
  // not the platform's values.
  const broker = await _brokerFor(opts);
  if (broker) {
    for (const k of TENANT_KEYS) map[k] = _tenantDefault(k);
    const own = await _tenantDeps().TenantSetting.find({ tenantId: broker }).lean();
    for (const d of own) map[d.key] = d.value;
  }
  return map;
};

/**
 * Warm the cache at startup — called from server.js so the very first
 * order doesn't pay the cache-miss cost.
 */
const warmCache = async () => {
  try {
    await getAllSettings();
  } catch (e) {
    // Non-fatal: hot path will lazy-load on first read.
    console.warn('[systemSettings] warmCache failed:', e.message);
  }
};

module.exports = {
  getSetting,
  getSettingSync,
  setSetting,
  getAllSettings,
  warmCache,
  DEFAULTS,
  TENANT_KEYS,
  isTenantKey,
};
