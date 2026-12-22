const { Plan, Subscription } = require('../models/Subscription');

/**
 * Resolve a user's effective plan.
 * - If no subscription record: returns the FREE plan
 * - If expired/cancelled: returns FREE
 * - If ACTIVE/TRIAL: returns the subscribed plan
 *
 * Cached briefly to avoid hitting DB on every order.
 */
const planCache = new Map(); // userId -> { plan, expiresAt }
const CACHE_TTL_MS = 30 * 1000;

// Plans are per broker: a user's plan is read in the user's broker — this
// also runs from workers and from the platform's console, outside it.
const inUserTenant = (userId, fn) => require('./tenantService').runAsUserTenant(userId, fn);

const getEffectivePlan = async (userId) => {
  const cached = planCache.get(String(userId));
  if (cached && cached.expiresAt > Date.now()) return cached.plan;

  const sub = await Subscription.findOne({ userId }).lean();
  let plan = null;
  let lapsedFromPaid = false;

  if (sub && (sub.status === 'ACTIVE' || sub.status === 'TRIAL')) {
    if (!sub.expiresAt || sub.expiresAt > new Date()) {
      plan = await inUserTenant(userId, () => Plan.findById(sub.planId).lean());
    } else {
      // ACTIVE/TRIAL but past expiry → a PAID plan has just lapsed.
      lapsedFromPaid = !!(sub.planCode && sub.planCode !== 'FREE');
    }
  }

  if (!plan) {
    plan = await inUserTenant(userId, () => Plan.findOne({ code: 'FREE', isActive: true }).lean());
  }

  // Failsafe — if even FREE plan isn't seeded, return a hardcoded default
  if (!plan) {
    plan = {
      code: 'FREE',
      name: 'Free',
      limits: { maxAccounts: 2, maxLeverageOverride: null, withdrawalDailyLimit: null },
      features: { feeDiscountPercent: '0', apiAccess: false, prioritySupport: false, copyTradingEnabled: false, affiliateBonus: '0' },
    };
  }

  planCache.set(String(userId), { plan, expiresAt: Date.now() + CACHE_TTL_MS });

  // ── Instant plan enforcement ──────────────────────────────────────────
  // The moment a PAID subscription lapses, suspend the user's over-cap
  // accounts immediately — don't make them wait for the hourly expiry sweep.
  // Idempotent (only writes when state changes); it self-limits to the short
  // window before the sweep flips the subscription to FREE. Awaited so callers
  // that re-read the account right after (e.g. order routing) see the result.
  if (lapsedFromPaid) {
    try {
      await require('./planEnforcementService').enforce(userId, plan, 'Subscription expired');
    } catch (e) {
      console.warn('[plan] instant enforce on expiry failed:', e.message);
    }
  }

  return plan;
};

const invalidateCache = (userId) => planCache.delete(String(userId));

/**
 * Check if user can create another account based on their plan.
 */
const canCreateAccount = async (userId) => {
  const TradingAccount = require('../models/TradingAccount');
  const plan = await getEffectivePlan(userId);
  const count = await TradingAccount.countDocuments({ userId, isActive: true });
  const rawMax = plan.limits?.maxAccounts;
  // null / negative = unlimited (POSTPAID). 0 stays as 0 (blocked).
  const unlimited = rawMax == null || rawMax < 0;
  const max = unlimited ? Infinity : rawMax;
  return {
    allowed: unlimited || count < max,
    current: count,
    max: unlimited ? null : max,
    planCode: plan.code,
  };
};

/**
 * Apply fee discount based on user's plan.
 * @returns adjusted fee amount as string-decimal
 */
const applyFeeDiscount = async (userId, originalFee) => {
  const plan = await getEffectivePlan(userId);
  const discount = Number(plan.features?.feeDiscountPercent || 0);
  if (discount <= 0) return originalFee;
  const adjusted = Number(originalFee) * (1 - discount);
  return adjusted.toFixed(8);
};

/**
 * Subscribe a user to a plan. In a real flow, this would be called after
 * payment provider confirms; here we accept a paymentRef field for that link.
 */
const subscribe = async ({ userId, planCode, billingCycle = 'MONTHLY', paymentRef }) => {
  const plan = await Plan.findOne({ code: planCode.toUpperCase(), isActive: true });
  if (!plan) throw new Error(`Plan ${planCode} not found`);

  // Cycle length is admin-configurable per plan (Plan.billingDays = value +
  // unit), falling back to the standard 30 / 365 DAYS when unset or invalid.
  // unit=MINUTES/HOURS enables ultra-fast testing of the expiry → suspension flow.
  const UNIT_MS = { MINUTES: 60 * 1000, HOURS: 60 * 60 * 1000, DAYS: 24 * 60 * 60 * 1000 };
  const unitMs = UNIT_MS[plan.billingDays?.unit] || UNIT_MS.DAYS;
  const monthlyVal = Number(plan.billingDays?.monthly) > 0 ? Number(plan.billingDays.monthly) : 30;
  const yearlyVal = Number(plan.billingDays?.yearly) > 0 ? Number(plan.billingDays.yearly) : 365;
  let expiresAt = null;
  if (billingCycle === 'MONTHLY') expiresAt = new Date(Date.now() + monthlyVal * unitMs);
  else if (billingCycle === 'YEARLY') expiresAt = new Date(Date.now() + yearlyVal * unitMs);
  // Postpaid plans are billed monthly IN ARREARS by the worker (billPostpaid),
  // NOT via a fixed-date expiry — otherwise they'd expire and downgrade since
  // their monthlyPrice is 0. Keep them non-expiring + seed the billing anchor
  // one month out (rates are per-month regardless of the chosen billingCycle).
  const isPostpaid = !!plan.features?.postPaid;
  if (isPostpaid) expiresAt = null;
  const nextBillingAt = isPostpaid ? new Date(Date.now() + monthlyVal * unitMs) : null;

  // Capture the previous plan so leverage audit row can show
  // "BASIC → VIP" in the history.
  const prevSub = await Subscription.findOne({ userId }).lean();
  const beforePlanCode = prevSub?.planCode || 'FREE';

  const update = {
    planId: plan._id,
    planCode: plan.code,
    status: 'ACTIVE',
    billingCycle,
    startedAt: new Date(),
    expiresAt,
    nextBillingAt,
    cancelledAt: null,
    autoRenew: true,
    ...(paymentRef && { lastPayment: paymentRef }),
  };

  const sub = await Subscription.findOneAndUpdate({ userId }, update, { upsert: true, new: true });
  invalidateCache(userId);

  // Plan change can shift the user's effective leverage (if they have
  // no admin override). Notify the leverage service so it can record
  // the transition AND push the new cap to the user's open WS sessions.
  if (beforePlanCode !== plan.code) {
    try {
      const leverageService = require('./leverageService');
      await leverageService.onPlanChange({
        userId,
        beforePlanCode,
        afterPlanCode: plan.code,
      });
      const fresh = await leverageService.getEffective(userId);
      try {
        const wsServer = require('../websocket/server');
        wsServer.notifyUser(userId, 'leverage', fresh);
      } catch (_) { /* WS optional */ }
    } catch (_) { /* leverage hook is non-fatal — sub still succeeds */ }

    // Apply maxAccounts cap — suspends excess accounts on downgrade,
    // lifts previously-suspended ones on upgrade. Non-fatal: if it
    // fails the subscription itself still stands and ops can re-run
    // enforcement manually.
    try {
      const planEnforcement = require('./planEnforcementService');
      const result = await planEnforcement.enforce(userId, plan, 'Plan change');
      if (result.suspended || result.lifted) {
        console.log(
          `[subscriptions] enforce userId=${userId} plan=${plan.code} suspended=${result.suspended} lifted=${result.lifted}`
        );
      }
      try {
        const wsServer = require('../websocket/server');
        wsServer.notifyUser(userId, 'accounts', { event: 'PLAN_ENFORCED', ...result });
      } catch (_) { /* WS optional */ }
    } catch (e) {
      console.error('[subscriptions] enforce failed:', e.message);
    }
  }

  return sub;
};

const cancel = async ({ userId, reason }) => {
  const sub = await Subscription.findOne({ userId });
  if (!sub) throw new Error('No active subscription');
  sub.status = 'CANCELLED';
  sub.cancelledAt = new Date();
  sub.cancelReason = reason || 'User cancelled';
  sub.autoRenew = false;
  await sub.save();
  invalidateCache(userId);
  return sub;
};

/**
 * Charge a user for a plan. BILLING SOURCES (Bonus Wallet is NEVER used):
 *   1. Main Wallet (SubscriptionWallet) — primary.
 *   2. Trading Wallet — secondary, ONLY when `subscription.allowTradingWallet`
 *      is enabled in system settings.
 * Throws a 402 INSUFFICIENT_SUBSCRIPTION_BALANCE if neither can cover it.
 * Returns a paymentRef object for subscriptionService.subscribe().
 *
 * @returns {Promise<{provider,transactionId?,amount,currency,paidAt}>}
 */
const { gte } = require('../utils/decimal');
const { AppError } = require('../utils/errors');

async function _chargeTradingWallet(userId, priceUsd, note) {
  const TradingAccount = require('../models/TradingAccount');
  const { Wallet } = require('../models/Wallet');
  const walletService = require('./walletService');
  const currencyService = require('./currencyService');
  const { WALLET_TX_TYPE } = require('../config/constants');

  const acc = await TradingAccount.findOne({ userId, accountType: { $nin: ['DEMO', 'VIRTUAL'] }, isActive: true })
    .sort({ createdAt: 1 }).lean();
  if (!acc) return null;
  const cur = acc.baseCurrency || 'USD';
  let amt = priceUsd;
  if (cur !== 'USD') {
    try { const r = Number(await currencyService.getUsdInrRate()) || 83; amt = priceUsd * r; }
    catch { return null; }
  }
  const w = await Wallet.findOne({ userId, accountId: acc._id, currency: cur }).lean();
  if (!w || !gte(w.balance, String(amt))) return null;
  await walletService.debit({
    userId, accountId: acc._id, currency: cur, amount: String(amt),
    type: WALLET_TX_TYPE.FEE, referenceType: 'subscription', note,
  });
  return { provider: 'TRADING_WALLET', amount: String(amt), currency: cur, paidAt: new Date() };
}

/**
 * Charge a plan price: Main Wallet first, Trading Wallet if the admin
 * allows it, never the Bonus Wallet.
 *
 * `planCode` and `billingCycle` are WRITTEN TO THE LEDGER ROW. They were
 * not passed before, and `SubscriptionTransaction` has held both fields all
 * along, so every plan charge ever recorded says `planCode: undefined` — a
 * billing row that cannot say what it billed for, and any report grouping
 * by plan silently wrong.
 *
 * @param {object}  p
 * @param {string}  p.userId
 * @param {number|string} p.amount        price in USD
 * @param {string}  [p.note]
 * @param {string}  [p.planCode]          e.g. PRO. Upper-cased.
 * @param {string}  [p.billingCycle]      MONTHLY | YEARLY. Upper-cased.
 */
async function chargePlan({ userId, amount, note, planCode, billingCycle }) {
  const price = Number(amount);
  if (!(price > 0)) return { provider: 'FREE', amount: '0', currency: 'USD', paidAt: new Date() };

  // Absent rather than empty: an empty string would be stored and would
  // read as a plan whose code is blank, which is worse than a null.
  const planCodeUp = planCode ? String(planCode).toUpperCase() : undefined;
  const cycleUp = billingCycle ? String(billingCycle).toUpperCase() : undefined;

  const subscriptionWalletService = require('./subscriptionWalletService');
  const systemSettings = require('./systemSettings.service');

  // 1) Main Wallet (primary).
  const mainW = await subscriptionWalletService.getOrCreate(userId);
  if (gte(mainW.balance, String(price))) {
    const { tx } = await subscriptionWalletService.debit({
      userId,
      amount: String(price),
      reason: 'SUBSCRIPTION_CHARGE',
      note,
      planCode: planCodeUp,
      billingCycle: cycleUp,
    });
    return { provider: 'MAIN_WALLET', transactionId: String(tx._id), amount: String(price), currency: tx.currency || 'USD', paidAt: new Date() };
  }

  // 2) Trading Wallet (secondary) — only if explicitly enabled.
  const allowTrading = (await systemSettings.getSetting('subscription.allowTradingWallet')) === true;
  if (allowTrading) {
    const charged = await _chargeTradingWallet(userId, price, note);
    if (charged) return charged;
  }

  // 3) Insufficient — NEVER fall back to the Bonus Wallet.
  throw new AppError(
    'Insufficient Main Wallet balance for this plan. Top up your Main Wallet to continue.',
    402,
    'INSUFFICIENT_SUBSCRIPTION_BALANCE',
    {
      balance: mainW.balance,
      needed: String(price),
      shortfall: String(Math.max(0, price - Number(mainW.balance)).toFixed(2)),
      currency: mainW.currency || 'USD',
    }
  );
}

// Renewals run from a worker: a plan is billed on the user's own broker's
// terms (its subscription settings) — tenantService.forUserTenant.
const chargePlanForBroker = require('./tenantService').forUserTenant(chargePlan, (args) => args && args.userId);

// The plan is looked up by code in the user's broker's catalogue — the worker
// (auto-renew) and a SUPER_ADMIN's grant call this outside that broker.
const subscribeForBroker = require('./tenantService').forUserTenant(subscribe, (args) => args && args.userId);

module.exports = { getEffectivePlan, canCreateAccount, applyFeeDiscount, subscribe: subscribeForBroker, cancel, invalidateCache, chargePlan: chargePlanForBroker };
