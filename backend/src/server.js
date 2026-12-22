require('dotenv').config();
const express = require('express');
const http = require('http');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');

const { connectDB } = require('./config/db');
const { assertSecrets } = require('./utils/jwt');
const { notFound, errorHandler } = require('./middleware/errorHandler');
const requestId = require('./middleware/requestId');
const resolveTenant = require('./middleware/resolveTenant');
const { requireFeature } = require('./middleware/tenantFeature');
const logger = require('./utils/logger');

// Fail-fast on misconfigured JWT secrets so a bad deployment crashes at
// boot instead of returning 500s once the first user tries to log in.
assertSecrets();
const matchingEngine = require('./matching-engine/MatchingEngine');
const wsBroadcaster = require('./websocket/server');
const backgroundWorker = require('./services/backgroundWorker');
const externalFeed = require('./services/externalFeedService');
const twelveDataFeed = require('./services/twelveDataFeed');
const oandaFeed = require('./services/oandaFeed');
const finnhubFeed = require('./services/finnhubFeed');
const angelFeed = require('./services/angelFeed');
const dhanFeed = require('./services/dhanFeed');
const yahooFeed = require('./services/yahooFeed');
const upstoxFeed = require('./services/upstoxFeed');
const priceSimulator = require('./services/priceSimulator');
const feedOrchestrator = require('./services/feedOrchestrator');
const emailService = require('./services/emailService');
const smsService = require('./services/smsService');
const pushService = require('./services/pushService');
const paymentService = require('./services/paymentService');
const observability = require('./services/observability');

// Routes
const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/user');
const walletRoutes = require('./routes/wallet');
const instrumentRoutes = require('./routes/instrument');
const tradingRoutes = require('./routes/trading');
const adminRoutes = require('./routes/admin');
const tenantRoutes = require('./routes/tenants');
const tenantConfigRoutes = require('./routes/tenantConfig');
const financeRoutes = require('./routes/finance');
const auditRoutes = require('./routes/audit');
const complianceRoutes = require('./routes/compliance');
// Copy Trading and the Partner / IB program are switched off platform-wide
// (config/features) — their routers are only loaded, and mounted, when on.
const FEATURES = require('./config/features');
const reportsRoutes = require('./routes/reports');
const subscriptionRoutes = require('./routes/subscription');
const subscriptionWalletRoutes = require('./routes/subscriptionWallet');
const accountPlansRoutes = require('./routes/accountPlans');
const algoRoutes = require('./routes/algo');
const fxRoutes = require('./routes/fx');
const watchlistRoutes = require('./routes/watchlist');
const bonusWalletRoutes = require('./routes/bonusWallet');
const hierarchyRoutes = require('./routes/hierarchy');
const chatRoutes = require('./routes/chat');
const adminOrdersRoutes = require('./routes/adminOrders');
const cmsRoutes = require('./routes/cms');
const globalAlertRoutes = require('./routes/globalAlerts');
// ── Indian stock market: broker-agnostic trading terminal (additive) ──
// Users trade through their OWN broker accounts (Dhan today; the adapter
// registry supports unlimited brokers). Entirely separate from the forex /
// crypto matching engine, which is unchanged.
const brokerRoutes = require('./routes/broker');
const brokerOrderRoutes = require('./routes/brokerOrders');
const brokerModule = require('./brokers');

const app = express();
app.set('trust proxy', 1);

// TEMPORARY: event loop lag monitor — logs whenever Node's event loop
// stalls beyond 200ms. Remove after diagnosis.
{
  let _last = Date.now();
  setInterval(() => {
    const now = Date.now();
    const lag = now - _last - 500;
    if (lag > 200) console.log('[EVENTLOOP] lag_ms=', lag, 'at', new Date().toISOString());
    _last = now;
  }, 500).unref();
}
// Sentry must be initialized BEFORE any other middleware
observability.initSentry(app);

// Security & general middleware. Helmet adds the standard secure-default
// response headers; we also enable a strict CSP that only allows our own
// origin + the inline scripts/styles emitted by Vite. Tighten further once
// every script source is enumerable.
// HTTPS posture is env-driven, NOT NODE_ENV-driven. A production NODE_ENV
// box behind plain HTTP (e.g. EC2 IP without TLS yet) would break under
// HSTS + upgrade-insecure-requests: browsers refuse to load static assets
// on the only working scheme. Gate both behind HTTPS_ENABLED=true so the
// app works on bare HTTP during initial rollout, then flip when you add
// CloudFlare / ALB / nginx in front.
const _httpsEnabled = (process.env.HTTPS_ENABLED || 'false').toLowerCase() === 'true';
app.use(helmet({
  // Disable HSTS entirely when we're not actually serving HTTPS.
  hsts: _httpsEnabled,
  // CSP is tricky on HTTP: `useDefaults` auto-injects upgrade-insecure-
  // requests which forces every JS/CSS fetch to https://, then they
  // fail because the box doesn't serve TLS. Only ship CSP when HTTPS
  // is genuinely available. Otherwise rely on the rest of helmet's
  // defaults (X-Content-Type-Options, X-Frame-Options, etc).
  contentSecurityPolicy: _httpsEnabled
    ? {
        useDefaults: true,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          // Google Fonts CDN — stylesheet ref + actual woff2 fetches.
          // `'unsafe-inline'` is required because the SPAs inject some
          // CSS via JS (toast styles, chart theme); tightening this
          // needs a nonce/hash workflow we don't have yet.
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'data:', 'https://fonts.gstatic.com'],
          imgSrc: ["'self'", 'data:', 'https:'],
          connectSrc: ["'self'", 'wss:', 'https:'],
          frameAncestors: ["'none'"],
        },
      }
    : false,
  crossOriginEmbedderPolicy: false,
  // Origin-Agent-Cluster header also misbehaves on plain HTTP origins —
  // browser complains and won't keep it on subsequent requests.
  originAgentCluster: _httpsEnabled,
  // COOP needs HTTPS; turn off until TLS is live.
  crossOriginOpenerPolicy: _httpsEnabled,
}));

// Request ID + a thin morgan replacement that emits one JSON line per
// request via our logger. The reqId is echoed into every log entry so a
// frontend bug report ("request id abc123 returned 500") maps directly
// to the matching server log line.
app.use(requestId);

// CORS — env-driven allowlist. Comma-separated list in CORS_ORIGINS, falls
// back to ADMIN_URL (the admin console) and its localhost default. The
// mobile app sends no Origin. Production MUST set CORS_ORIGINS explicitly.
const _corsOrigins = (process.env.CORS_ORIGINS
  ? process.env.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean)
  : [process.env.ADMIN_URL || 'http://localhost:5174']
);
app.use(
  cors({
    origin: (origin, cb) => {
      // Allow same-origin / curl (no Origin header).
      if (!origin) return cb(null, true);
      if (_corsOrigins.includes(origin)) return cb(null, true);
      // Dev convenience: accept ANY localhost/127.0.0.1 port so a Vite dev
      // server on a non-default port (5175, etc.) isn't blocked. Never enabled
      // in production (which must set CORS_ORIGINS explicitly).
      if (process.env.NODE_ENV !== 'production'
        && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) return cb(null, true);
      // A white-label broker's own domain (https only) — its site is usually
      // same-origin behind nginx, but one hosted elsewhere calls in from it.
      // Only an ACTIVE broker's listed domain: unknown hosts resolve to the
      // platform and stay on the allowlist rule above.
      let host = null;
      try { const u = new URL(origin); if (u.protocol === 'https:') host = u.hostname; } catch (_) { /* not a URL */ }
      if (!host) {
        logger.warn('CORS blocked', { origin, allowed: _corsOrigins });
        return cb(new Error('Not allowed by CORS'));
      }
      return require('./services/tenantService').resolveByHost(host)
        .then((t) => {
          if (t && !t.isDefault) return cb(null, true);
          logger.warn('CORS blocked', { origin, allowed: _corsOrigins });
          return cb(new Error('Not allowed by CORS'));
        })
        .catch(() => cb(new Error('Not allowed by CORS')));
    },
    credentials: true,
  })
);
// 15mb global limit to accommodate KYC document uploads (compliance route
// previously mounted its own 15mb parser, but Express only runs the FIRST
// matching json parser, so a 2mb global cap meant KYC uploads >2MB would
// 413 before reaching the per-route parser). Most other endpoints have
// their own size validation downstream.
app.use(express.json({ limit: '15mb' }));
app.use(morgan('dev'));

// Prometheus metrics (after parsing, before routes — so it captures all routes)
observability.initPrometheus(app);

// Which broker (tenant) each API request is for, from its Host — and the
// tenant context every model write below stamps. Unknown hosts are DEFAULT.
app.use('/api', resolveTenant);

// Rate limits
const authLimiter = rateLimit({ windowMs: 60 * 1000, max: 600 });
const orderLimiter = rateLimit({ windowMs: 60 * 1000, max: Number(process.env.RATE_LIMIT_ORDERS_PER_MIN) || 60 });
app.use('/api/auth', authLimiter);
app.use('/api/trading/orders', orderLimiter);

// Liveness — cheap process-alive probe (k8s `livenessProbe`). Returns OK
// as long as Node is responsive; doesn't validate DB / dependencies.
app.get('/api/health', (req, res) =>
  res.json({ status: 'ok', uptime: process.uptime(), ts: new Date().toISOString() })
);

// Readiness — used by k8s/load-balancers to decide whether to send traffic.
// Pings DB; if it fails we return 503 so the LB drains us until recovery.
// Cheap and frequent — keep it under ~100ms.
const mongoose = require('mongoose');
app.get('/api/ready', async (req, res) => {
  try {
    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({ status: 'not-ready', reason: 'db-disconnected' });
    }
    await mongoose.connection.db.admin().ping();
    res.json({ status: 'ready', uptime: process.uptime() });
  } catch (e) {
    logger.warn('Readiness check failed', { err: e });
    res.status(503).json({ status: 'not-ready', reason: e.message });
  }
});

// Routes
// Razorpay webhook is unauthenticated (HMAC-signed) and lives OUTSIDE
// the wallet router so it doesn't run the JWT middleware.
if (walletRoutes.razorpayWebhookHandler) {
  app.post('/api/webhooks/razorpay', walletRoutes.razorpayWebhookHandler);
}

app.use('/api/auth', authRoutes);
app.use('/api/user', userRoutes);
console.log('[server] mounting /api/wallet · type:', typeof walletRoutes, '· has .use?', typeof walletRoutes.use === 'function');
app.use('/api/wallet', walletRoutes);
app.use('/api/instruments', instrumentRoutes);
app.use('/api/trading', tradingRoutes);
// Brokers (tenants) — SUPER_ADMIN only; before /api/admin so its own gate runs.
app.use('/api/admin/tenants', tenantRoutes);
// Who this site is (name, logo, colours, features) — public, by Host.
app.use('/api/tenant', tenantConfigRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/finance', financeRoutes);
app.use('/api/audit', auditRoutes);
app.use('/api/compliance', complianceRoutes);
// A broker's feature switches gate whole modules (middleware/tenantFeature).
// Off platform-wide by default (config/features): unmounted, /api/partner 404s.
if (FEATURES.PARTNER_PROGRAM) {
  app.use('/api/partner', requireFeature('referral'), require('./routes/partner'));
}
app.use('/api/reports', reportsRoutes);
app.use('/api/subscriptions', subscriptionRoutes);
app.use('/api/subscription-wallet', subscriptionWalletRoutes);
app.use('/api/account-plans', accountPlansRoutes);
// Off platform-wide by default (config/features): unmounted, /api/copy-trading 404s.
if (FEATURES.COPY_TRADING) {
  app.use('/api/copy-trading', requireFeature('copyTrading'), require('./routes/copyTrading'));
}
// Algorooms link: SSO out, strategy orders in (routes/algo gates on the `algo` feature).
app.use('/api/algo', algoRoutes);
app.use('/api/fx', fxRoutes);
app.use('/api/watchlists', watchlistRoutes);
app.use('/api/bonus-wallet', bonusWalletRoutes);
// Mounted at /api/hierarchy (NOT under /api/admin) so it doesn't inherit
// the admin router's blanket requireAdmin (2FA + admin-only) gate — that
// would lock MANAGERs out of their scoped read endpoints.
app.use('/api/hierarchy', hierarchyRoutes);
app.use('/api/chat', requireFeature('supportTickets'), chatRoutes);
// Mounted OUTSIDE /api/admin so MANAGERs (blocked by requireAdmin) can reach
// their scoped, view-only Orders Management endpoints. Role gating is inside.
app.use('/api/order-management', adminOrdersRoutes);
// Public CMS — footer pages + Daily News Updates. No auth (optional inside).
app.use('/api/cms', cmsRoutes);
// Global Alert Popups — user pending/ack (any authed user) + admin management.
app.use('/api/alerts', globalAlertRoutes);
// Signals & Research — clients read their broker's signals + live technicals.
app.use('/api/signals', require('./routes/signals'));

// ── Broker-agnostic Indian stock trading (Dhan + future brokers) ──────
// /api/orders is the single order endpoint the frontend calls for ANY
// broker; BrokerRouter picks the adapter. Distinct from /api/trading/orders
// (forex/crypto matching engine), which keeps its own behaviour.
app.use('/api/broker', brokerRoutes);
app.use('/api/orders', brokerOrderRoutes);

// ─── The admin console SPA and the site's own pages ─────────────────
// Production flow: `vite build` in admin/ produces dist/, which the
// Dockerfile copies into backend/public/admin/ — served at /admin/*, with
// index.html for any deep link. We check for the actual index.html (not
// just the folder), so an empty public/ in dev changes nothing.
//
// There is no web trading client any more (removed 2026-11-26 — trading is
// in the mobile app). The root of a site serves routes/sitePages: a landing
// page with the app download link, and the pages emailed links open
// (verify-email, reset-password).
const path = require('path');
const fs = require('fs');
const adminDir = path.join(__dirname, '..', 'public', 'admin');
const adminIndex = path.join(adminDir, 'index.html');

if (fs.existsSync(adminIndex)) {
  app.use('/admin', express.static(adminDir, { maxAge: '1y', index: false }));
  app.get('/admin/*', (req, res) => {
    res.sendFile(adminIndex);
  });
  logger.info('Admin SPA mounted at /admin');
}

// The platform's logo (TradeMaxPro), public: the default footer.config
// logoUrl points here, so the app and emails can show it. Shipped with the
// image (src/assets is inside the Docker build context).
app.use('/brand', express.static(path.join(__dirname, 'assets', 'brand'), {
  maxAge: '7d', index: false, fallthrough: true,
  // A public logo, meant to be shown from other origins too (the admin
  // console in dev, emails, the app); helmet's default is same-origin.
  setHeaders: (res) => res.set('Cross-Origin-Resource-Policy', 'cross-origin'),
}));

app.use(require('./routes/sitePages'));

// 404 + error handler (Sentry catches errors before our handler)
app.use(notFound);
app.use(observability.sentryErrorHandler());
app.use(errorHandler);

const PORT = process.env.PORT || 5080;

const start = async () => {
  await connectDB();

  // The platform's own tenant (DEFAULT) — every pre-tenancy record and any
  // host no broker claims. Idempotent; a failure only delays stamping to
  // the next boot, so it must not stop the server.
  try { await require('./services/tenantService').ensureDefaultTenant(); }
  catch (e) { logger.warn('default tenant could not be ensured', { err: e.message }); }

  // TENANCY_ENFORCE is honoured only once the DEFAULT backfill has run —
  // otherwise every pre-tenancy row would vanish from its owner's screen.
  try {
    const r = await require('./services/tenantService').checkEnforcementReady();
    if (r.missing && r.missing.length) {
      logger.error('TENANCY_ENFORCE is set but rows without a tenant remain — enforcement stays OFF. Run scripts/migrate-default-tenant.js --apply', { collections: r.missing });
    } else if (r.enforcing) {
      logger.info('Tenant enforcement ON');
    }
  } catch (e) { logger.warn('tenant enforcement readiness check failed', { err: e.message }); }

  emailService.initEmail();
  smsService.init();
  pushService.init();
  paymentService.init();

  // Candle retention — prune old fine-grained OHLC so the DB doesn't grow
  // unbounded (candles were ~99% of storage; enough to fill an Atlas free tier).
  try { require('./services/candleService').startCandleRetention(); }
  catch (e) { logger.warn('candle retention scheduler failed to start', { err: e }); }

  // Warm the system-settings cache so the first order doesn't pay the
  // cache-miss cost on `routingMode` lookup.
  const systemSettings = require('./services/systemSettings.service');
  await systemSettings.warmCache();
  logger.info('System settings cache warmed', { settings: await systemSettings.getAllSettings() });

  // Ensure canonical subscription plans exist (idempotent). Adds any
  // plan that's missing from the DB without touching existing rows.
  try {
    const { ensureDefaultPlans } = require('./services/planBootstrap');
    await ensureDefaultPlans();
  } catch (e) {
    logger.error('Plan bootstrap failed', { err: e });
  }

  // Ensure canonical trading-account tiers (Standard / IC / Pro / etc)
  // exist in the AccountPlan collection. Idempotent — admin edits to
  // existing tiers survive restarts; only missing codes are inserted.
  try {
    const accountPlansService = require('./services/accountPlansService');
    await accountPlansService.ensureDefaultPlans();
  } catch (e) {
    logger.error('AccountPlan bootstrap failed', { err: e });
  }

  // One-time backfill: any instrument still carrying the legacy
  // maxLeverage=100 (or null/0/undefined) gets bumped to the Unlimited
  // sentinel (999999). Admin-set caps (anything ≥1 and ≠100) are left
  // alone. Runs every boot but only touches rows that need lifting.
  try {
    const Instrument = require('./models/Instrument');
    const UNLIMITED = 999999;
    const res = await Instrument.updateMany(
      { $or: [
        { maxLeverage: { $exists: false } },
        { maxLeverage: null },
        { maxLeverage: 0 },
        { maxLeverage: 100 },
      ]},
      { $set: { maxLeverage: UNLIMITED } }
    );
    if (res.modifiedCount) {
      logger.info(`Instrument leverage backfill: ${res.modifiedCount} instrument(s) lifted to Unlimited`);
    }
  } catch (e) {
    logger.error('Instrument leverage backfill failed', { err: e });
  }

  // One-time backfill: stamp commissionType on instruments missing it.
  // A non-zero commissionPercent ⇒ PERCENTAGE, otherwise FIXED. Also zeroes
  // the inactive field so the two methods can never both charge.
  try {
    const Instrument = require('./models/Instrument');
    const needType = { $or: [{ commissionType: { $exists: false } }, { commissionType: null }] };
    const [toPct, toFixed] = await Promise.all([
      Instrument.updateMany(
        { ...needType, $expr: { $gt: [{ $toDouble: { $ifNull: ['$commissionPercent', '0'] } }, 0] } },
        { $set: { commissionType: 'PERCENTAGE', commissionPerTrade: '0' } }
      ),
      Instrument.updateMany(
        { ...needType, $expr: { $lte: [{ $toDouble: { $ifNull: ['$commissionPercent', '0'] } }, 0] } },
        { $set: { commissionType: 'FIXED', commissionPercent: '0' } }
      ),
    ]);
    const n = (toPct.modifiedCount || 0) + (toFixed.modifiedCount || 0);
    if (n) logger.info(`Instrument commissionType backfill: ${n} instrument(s) migrated`);
  } catch (e) {
    logger.error('Instrument commissionType backfill failed', { err: e });
  }

  const server = http.createServer(app);
  // Attach WebSocket and wire the engine's broadcaster BEFORE hydrating from
  // DB. hydrateFromDB doesn't currently broadcast, but the engine's book.add
  // path can; doing this in the right order makes it safe to refactor later
  // and avoids a null-broadcaster surprise.
  wsBroadcaster.attach(server);
  matchingEngine.setBroadcaster(wsBroadcaster);
  await matchingEngine.hydrateFromDB();
  // Start the WAL + write-behind workers and replay any un-applied journal
  // entries (crash recovery). No-op unless MATCHING_WRITE_BEHIND=on.
  await matchingEngine.startWriteBehind();

  backgroundWorker.setBroadcaster(wsBroadcaster);
  backgroundWorker.start(5000);
  // Disabling an instrument cancels orders and can force-close positions, so
  // the affected users get told live rather than discovering it themselves.
  require('./services/instrumentAdmin.service').setBroadcaster(wsBroadcaster);
  externalFeed.setBroadcaster(wsBroadcaster);
  externalFeed.start().catch((e) => console.error('[ExternalFeed] failed:', e.message));
  twelveDataFeed.setBroadcaster(wsBroadcaster);
  twelveDataFeed.start();
  oandaFeed.setBroadcaster(wsBroadcaster);
  oandaFeed.start();
  finnhubFeed.setBroadcaster(wsBroadcaster);
  finnhubFeed.start();
  angelFeed.setBroadcaster(wsBroadcaster);
  angelFeed.start();
  dhanFeed.setBroadcaster(wsBroadcaster);
  dhanFeed.start();
  yahooFeed.setBroadcaster(wsBroadcaster);
  yahooFeed.start();
  upstoxFeed.setBroadcaster(wsBroadcaster);
  upstoxFeed.start();
  priceSimulator.setBroadcaster(wsBroadcaster);
  priceSimulator.start().catch((e) => console.error('[PriceSim] failed:', e.message));
  feedOrchestrator.start();

  // Broker module (Indian stock market). Registers broker adapters, starts the
  // adapter pool + order-stream supervisor, and wires broker order updates to
  // the SAME websocket broadcaster the rest of the platform uses (channel
  // `user:broker:order`). init() never throws — a broker-module failure must
  // not stop the forex/crypto platform from serving.
  brokerModule.init({ broadcaster: wsBroadcaster });

  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
      logger.error('Port already in use', { port: PORT, err });
      console.error(`Port ${PORT} is already in use. Set PORT in environment or stop the process using it.`);
      process.exit(1);
    }
    logger.error('Server startup error', { err });
    process.exit(1);
  });

  server.listen(PORT, () => {
    logger.info('Server listening', { port: PORT, ws: `ws://localhost:${PORT}/ws` });
  });

  // Graceful shutdown — production orchestrators (k8s, Render, Railway)
  // send SIGTERM before SIGKILL. We have ~10s to:
  //   1. Stop accepting new HTTP connections
  //   2. Stop the background worker (no new orders created)
  //   3. Drain WS clients
  //   4. Close the DB pool
  // Beyond ~25s the orchestrator force-kills us, so we exit early if
  // shutdown completes faster.
  const _shutdown = async (signal) => {
    logger.info('Shutdown signal received', { signal });
    let exitCode = 0;
    server.close((err) => {
      if (err) { logger.error('HTTP close error', { err }); exitCode = 1; }
    });
    try { backgroundWorker.stop && backgroundWorker.stop(); } catch (e) { logger.warn('Worker stop failed', { err: e }); }
    // Drain the broker queues + close broker sockets BEFORE the DB closes, so
    // in-flight orders finish writing their lifecycle rows.
    try { await brokerModule.shutdown(); } catch (e) { logger.warn('Broker module shutdown failed', { err: e }); }
    // Flush the WAL + write-behind buffers BEFORE closing the DB so no
    // acknowledged-but-unflushed write is lost (no-op unless cutover is on).
    try { await matchingEngine.drainWriteBehind(); } catch (e) { logger.warn('Write-behind drain failed', { err: e }); }
    try { wsBroadcaster.close && wsBroadcaster.close(); } catch (e) { logger.warn('WS close failed', { err: e }); }
    try { await require('mongoose').disconnect(); } catch (e) { logger.warn('DB disconnect failed', { err: e }); }
    setTimeout(() => process.exit(exitCode), 500).unref();
  };
  process.on('SIGTERM', () => _shutdown('SIGTERM'));
  process.on('SIGINT',  () => _shutdown('SIGINT'));
};

start().catch((e) => {
  logger.error('Server failed to start', { err: e });
  process.exit(1);
});
