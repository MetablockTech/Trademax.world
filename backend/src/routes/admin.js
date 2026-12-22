const express = require('express');
const c = require('../controllers/adminController');
const mac = require('../controllers/managerAccessController');
const aac = require('../controllers/adminAccessController');
const cmsPages = require('../controllers/cmsPageController');
const cmsNews = require('../controllers/cmsNewsController');
const adminBrokers = require('../controllers/adminBrokerController');
// Copy Trading and the Partner / IB program are off platform-wide by default
// (config/features): their admin endpoints below are only mounted when on.
const FEATURES = require('../config/features');
const { authenticate, requireAdmin, requireRole } = require('../middleware/auth');
const { ROLES } = require('../config/constants');
const riskService = require('../services/riskService');
const { sendSuccess, asyncHandler, AppError } = require('../utils/errors');
const { effectiveAdminPermissions, adminPermissionForPath } = require('../config/adminPermissions');

const router = express.Router();

router.use(authenticate, requireAdmin);

// ── Per-admin module enforcement (Admin Access Control) ──
// SUPER_ADMIN (and non-admin staff) bypass. An ADMIN is blocked from any
// /api/admin sub-path whose module the Super Admin has turned OFF for them.
// Ungated paths (no catalog mapping) are always allowed.
router.use((req, res, next) => {
  if (!req.user || req.user.role !== ROLES.ADMIN) return next();
  const key = adminPermissionForPath(req.path);
  if (!key) return next();
  const perms = effectiveAdminPermissions(req.user.adminPermissions);
  if (perms[key]) return next();
  return next(new AppError('This module is disabled for your account by the Super Admin.', 403, 'MODULE_FORBIDDEN'));
});

// ── Admin Access Control (Super Admin only) ──
router.get('/admin-access/meta', aac.meta);
router.get('/admin-access', aac.matrix);
router.put('/admin-access/:id', aac.setPermissions);

router.get('/dashboard', c.dashboard);
router.get('/dashboard/analytics', c.getDashboardAnalytics);

// ── CMS: Pages (footer/explore content). Gated by the CMS admin module. ──
// `reorder` is declared before `:id` so the literal path isn't shadowed.
router.get('/cms/pages', cmsPages.adminList);
router.post('/cms/pages', cmsPages.adminCreate);
router.put('/cms/pages/reorder', cmsPages.adminReorder);
router.get('/cms/pages/:id', cmsPages.adminGet);
router.put('/cms/pages/:id', cmsPages.adminUpdate);
router.post('/cms/pages/:id/publish', cmsPages.adminPublish);
router.delete('/cms/pages/:id', cmsPages.adminDelete);

// Footer brand / address / socials / copyright (the multi-column footer chrome).
router.get('/cms/footer-config', cmsPages.getFooterConfig);
router.put('/cms/footer-config', cmsPages.setFooterConfig);

// Economic calendar — admin-managed events + show/hide toggle.
router.get('/cms/economic-config', cmsPages.getEconomicConfig);
router.put('/cms/economic-config', cmsPages.setEconomicConfig);

// Knowledge base — admin-managed help articles (+ optional video).
router.get('/cms/knowledge-config', cmsPages.getKnowledgeConfig);
router.put('/cms/knowledge-config', cmsPages.setKnowledgeConfig);

// App download — the APK links for the landing page, and which one it shows.
router.get('/cms/app-download-config', cmsPages.getAppDownloadConfig);
router.put('/cms/app-download-config', cmsPages.setAppDownloadConfig);

// Service times — the support / deposit / withdrawal turnaround the pages promise.
// ── Trading Rules: the broker's house rules + the two compliance reports ──
const trc = require('../controllers/tradingRulesController');
router.get('/trading-rules', trc.getRules);
router.put('/trading-rules', trc.setRules);
router.get('/trading-rules/activity', trc.activity);
router.get('/trading-rules/shared-access', trc.sharedAccess);

// ── Signals & Research: the desk publishes BUY/SELL calls (entry, SL, targets) ──
const sig = require('../controllers/signalController');
router.get   ('/signals',                    sig.adminList);
router.post  ('/signals',                    sig.create);
router.get   ('/signals/technicals/:symbol', sig.technicalsFor);
router.put   ('/signals/:id',                sig.update);
router.post  ('/signals/:id/close',          sig.close);
router.delete('/signals/:id',                sig.remove);

router.get('/cms/service-times-config', cmsPages.getServiceTimesConfig);
router.put('/cms/service-times-config', cmsPages.setServiceTimesConfig);

// ── CMS: News (Daily News Updates). ──
router.get('/cms/news', cmsNews.adminList);
router.post('/cms/news', cmsNews.adminCreate);
router.get('/cms/news/:id', cmsNews.adminGet);
router.put('/cms/news/:id', cmsNews.adminUpdate);
router.post('/cms/news/:id/publish', cmsNews.adminPublish);
router.delete('/cms/news/:id', cmsNews.adminDelete);

// ── Manager Access Control (Super Admin; Admin when delegation is ON) ──
// `settings` declared before `:id` so the literal path isn't shadowed.
router.get('/manager-access/meta', mac.meta);
router.get('/manager-access', mac.matrix);
router.put('/manager-access/settings', mac.setDelegation);
router.put('/manager-access/:id', mac.setPermissions);
router.post('/manager-access/:id/access', mac.setAccess);

router.get('/users', c.listUsers);
router.get('/users/:id', c.getUser);
router.put('/users/:id/status', c.updateUserStatus);
router.post('/users/:id/kyc-review', c.reviewKyc);
router.post('/users/:id/balance-adjustment', c.adjustBalance);
if (FEATURES.PARTNER_PROGRAM) {
  router.post('/users/:id/affiliate-bonus', c.creditAffiliateBonus);
  router.post('/users/:id/set-referrer', c.setReferrer);
  router.get('/users/:id/referral-diagnostic', c.referralDiagnostic);
}

// Leverage management (admin → user override + audit)
router.get   ('/users/:id/leverage',         c.getLeverage);
router.put   ('/users/:id/leverage',         c.setLeverage);
router.delete('/users/:id/leverage',         c.clearLeverage);
router.get   ('/users/:id/leverage/history', c.getLeverageHistory);
router.post  ('/leverage/bulk',              c.bulkSetLeverage);

router.get('/withdrawals', c.listWithdrawals);
router.post('/withdrawals/:id/approve', c.approveWithdrawal);
router.post('/withdrawals/:id/reject', c.rejectWithdrawal);

router.get('/deposits', c.listDeposits);
router.post('/deposits/:id/confirm', c.confirmDeposit);
router.post('/deposits/:id/reject', c.rejectDeposit);

router.get('/audit-log', c.listAuditLog);
router.get('/reports/trades', c.tradesReport);

// Support Tickets — user-submitted feedback inbox (list / detail / status +
// internal note / reply-to-user). ADMIN is scoped to their subtree in the
// controller; SUPER_ADMIN sees all.
router.get('/support-tickets', c.listFeedback);
router.get('/support-tickets/:id', c.getFeedback);
router.put('/support-tickets/:id', c.updateFeedback);
router.post('/support-tickets/:id/reply', c.replyFeedback);

// User-to-user transfer log (paired ledger rows enriched with names).
router.get('/transfers/user', c.listUserTransfers);

// Partner / Referral admin endpoints (only while the program is on).
if (FEATURES.PARTNER_PROGRAM) {
  router.get('/partners',              c.listPartners);
  router.get('/partners/analytics',    c.partnerAnalytics);
  router.put('/partners/:id/level',    c.setPartnerLevel);
  router.post('/partners/:id/block',   c.setPartnerBlocked);
}

// Update per-account execution config (book type / LP / leverage / etc.)
// Kept for backwards-compat with older admin builds; new global routing
// supersedes per-account choices in orderRouter.service.
router.patch('/accounts/:accountId/execution-config', c.updateAccountExecutionConfig);

// Per-user risk controls (forceABook override, userGroup, blockedInstruments)
router.patch('/users/:id/risk-controls', c.updateUserRiskControls);

// Global system settings — execution mode + default LP provider.
// These are the SINGLE knobs that decide INTERNAL_MATCHING / B-Book / A-Book /
// Hybrid platform-wide (per-user overrides live on risk-controls).
router.get('/system/settings', c.getSystemSettings);
router.put('/system/settings', c.updateSystemSettings);
// Deposit payment details (where clients send money) — gated by SETTINGS module.
router.get('/system/deposit-details', c.getDepositDetails);
router.put('/system/deposit-details', c.updateDepositDetails);

// ── Copy trading: Master & Strategy Management ──
// Two lists over the same data (masters / strategies) plus the monthly fee
// buckets that decide what a master may withdraw. Only while copy trading is on.
if (FEATURES.COPY_TRADING) {
  const adminCopy = require('../controllers/adminCopyTradingController');
  router.get('/copy-trading/stats', adminCopy.stats);
  router.get('/copy-trading/masters', adminCopy.masters);
  router.get('/copy-trading/strategies', adminCopy.strategies);
  router.get('/copy-trading/strategies/:id', adminCopy.strategyDetail);
  router.post('/copy-trading/bulk', adminCopy.bulkAction);
  router.post('/copy-trading/fee-periods/rebuild', adminCopy.rebuildFeePeriods);
  router.post('/copy-trading/fee-periods/:id/release', adminCopy.releaseFeePeriod);
}

// Broker Terminal client access — WHO gets the terminal at all.
router.get('/brokers/access', adminBrokers.access);
router.put('/brokers/access', adminBrokers.setAccessDefault);
router.get('/brokers/access/users', adminBrokers.accessUsers);
router.put('/brokers/access/users/:id', adminBrokers.setUserAccess);
// WHICH brokers a client may connect (empty list = all).
router.get('/brokers/catalogue', adminBrokers.catalogue);
router.put('/brokers/access/users/:id/brokers', adminBrokers.setUserBrokers);

// Portfolio — platform-wide statistics, SUPER_ADMIN only (403 otherwise).
router.get('/portfolio', requireRole(ROLES.SUPER_ADMIN), c.getPortfolio);

// Execution-mode analytics + routing-decision audit log.
router.get('/execution/stats', c.getExecutionStats);
router.get('/execution/decisions', c.listRoutingDecisions);

// Multi-account management.
// NOTE: static paths (/accounts/users, /accounts/bulk) MUST be registered
// before the dynamic /accounts/:accountId, or ":accountId" would swallow them.
router.get('/accounts/users',                      c.listAccountUsers);          // user-first list
router.get('/accounts/users/:userId/accounts',     c.getUserAccounts);           // lazy child list
router.get('/accounts/groups',                     c.listAccountGroups);         // distinct group list (for filter)
router.post('/accounts/bulk',                      c.bulkAccountAction);         // bulk actions
router.get('/accounts',                            c.listAccounts);              // (legacy) flat list
router.get('/accounts/:accountId',                 c.getAccountDetail);
router.get('/accounts/:accountId/positions',       c.getAccountPositions);
router.patch('/accounts/:accountId/status',        c.setAccountStatus);
router.post('/accounts/:accountId/notes',          c.addAccountNote);

// Live OPEN-position volume per symbol (buy / sell / net) for the Instruments page.
router.get   ('/instruments/live-volume',                c.instrumentLiveVolume);

// ── Market Exposure Dashboard (SUPER_ADMIN: platform; ADMIN: own hierarchy).
// requireAdmin (router-level) already blocks MANAGER/USER. ──
router.get('/exposure/summary',     c.exposureSummary);
router.get('/exposure/instruments', c.exposureInstruments);
router.get('/exposure/buy',         c.exposureBuy);
router.get('/exposure/sell',        c.exposureSell);
router.get('/exposure/net',         c.exposureNet);

// ── Currency configuration: exchange rates + payment methods ──────────
const fxc = require('../controllers/fxController');
router.get('/fx/rates',                      fxc.adminListRates);
router.put('/fx/rates/:currency',            fxc.adminUpsertRate);
router.get('/fx/payment-methods',            fxc.adminListMethods);
router.put('/fx/payment-methods/:code',      fxc.adminUpsertMethod);

// A white-label broker's own Razorpay keys — its clients pay the broker.
const gatewayc = require('../controllers/paymentGatewayController');
router.get('/payment-gateway', gatewayc.get);
router.put('/payment-gateway', gatewayc.update);

// A white-label broker's own LP accounts — where its A-book flow is hedged.
const liquidityc = require('../controllers/liquidityController');
router.get('/liquidity', liquidityc.get);
router.put('/liquidity', liquidityc.update);

// ── Verified withdrawal destinations (review + verify) ────────────────
const awm = require('../controllers/withdrawalMethodController');
router.get  ('/withdrawal-methods',            awm.adminList);
router.patch('/withdrawal-methods/:id/status', awm.adminSetStatus);

// ── Instrument Management: enable / disable, market data, visibility ──
// Static `auto-add` paths are declared BEFORE `/instruments/:symbol/...` so
// "auto-add" is never parsed as a symbol.
const ia = require('../controllers/instrumentAdminController');
router.get   ('/instruments/auto-add',            ia.getAutoAdd);
router.put   ('/instruments/auto-add',            ia.setAutoAdd);
router.get   ('/instruments/:symbol/impact',      ia.impact);
router.post  ('/instruments/:symbol/disable',     ia.disable);
router.post  ('/instruments/:symbol/enable',      ia.enable);
router.patch ('/instruments/:symbol/flags',       ia.flags);
// Security under ban — close-only with "Security is under ban" (platform-wide).
router.post  ('/instruments/:symbol/ban',         ia.ban);

// Scheduled instrument leverage / volume overrides (admin CRUD).
const ov = require('../controllers/instrumentOverrideController');
router.get   ('/instruments/:symbol/leverage-overrides', ov.listLeverage);
router.post  ('/instruments/:symbol/leverage-overrides', ov.createLeverage);
router.put   ('/leverage-overrides/:id',                 ov.updateLeverage);
router.delete('/leverage-overrides/:id',                 ov.deleteLeverage);
router.get   ('/instruments/:symbol/volume-overrides',   ov.listVolume);
router.post  ('/instruments/:symbol/volume-overrides',   ov.createVolume);
router.put   ('/volume-overrides/:id',                    ov.updateVolume);
router.delete('/volume-overrides/:id',                    ov.deleteVolume);

// Account metrics for any user
router.get(
  '/accounts/:accountId/metrics',
  asyncHandler(async (req, res) => {
    // assuming admin can read any account's metrics; userId is derived from account
    const TradingAccount = require('../models/TradingAccount');
    const account = await TradingAccount.findById(req.params.accountId);
    if (!account) return res.status(404).json({ success: false, error: { message: 'Account not found' } });
    const metrics = await riskService.calculateAccountMetrics(account.userId, account._id, account.baseCurrency);
    sendSuccess(res, metrics);
  })
);

// Trigger affiliate commission payout batch (run on a cron in production).
// Part of the Partner / IB program — only while it is on.
if (FEATURES.PARTNER_PROGRAM) {
  router.post(
    '/affiliate/payout',
    asyncHandler(async (req, res) => {
      const affiliateService = require('../services/affiliateService');
      const paid = await affiliateService.runPayoutBatch();
      sendSuccess(res, { paid });
    })
  );
}

// B-book exposure for an instrument (broker risk view)
router.get(
  '/exposure/:symbol',
  asyncHandler(async (req, res) => {
    const routingService = require('../services/routingService');
    const exposure = await routingService.getBBookExposure(req.params.symbol.toUpperCase());
    sendSuccess(res, exposure);
  })
);

// ============== Feed orchestrator (data feed status) ==============
router.get(
  '/data-feeds',
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const orch = require('../services/feedOrchestrator');
    sendSuccess(res, orch.getStatus());
  })
);

router.post(
  '/data-feeds/force-switch',
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { provider } = req.body;
    if (!provider) throw new AppError('provider required', 400);
    const orch = require('../services/feedOrchestrator');
    const result = orch.forceSwitch(provider);
    sendSuccess(res, result);
  })
);

// ── Corporate actions (split / bonus / dividend / merger / demerger / lot
// size change, and the square-off before the ex-date). Gated by the
// INSTRUMENTS admin module (config/adminPermissions); platform-only for
// brokers (config/brokerAdminAccess). ──
const corpActions = require('../controllers/corporateActionController');
router.get('/corporate-actions', corpActions.list);
router.post('/corporate-actions', corpActions.create);
router.patch('/corporate-actions/:id', corpActions.update);
router.delete('/corporate-actions/:id', corpActions.remove);

// ── Recommended markets (drives the ticker strip + "Recommended" selector tab).
// `reorder` declared before `:id` so the literal path isn't swallowed. Gated by
// the INSTRUMENTS admin module (see config/adminPermissions). ──
const recMarkets = require('../controllers/recommendedMarketController');
router.get('/recommended-markets', recMarkets.adminList);
router.post('/recommended-markets', recMarkets.adminCreate);
router.put('/recommended-markets/reorder', recMarkets.adminReorder);
router.delete('/recommended-markets/:id', recMarkets.adminRemove);

module.exports = router;
