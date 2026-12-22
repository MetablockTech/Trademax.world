/**
 * What a BROKER_ADMIN may call — an ALLOW-list, enforced in middleware/auth.
 * A broker's ADMIN-role staff are held to the same list (Phase 6): they pass
 * requireAdmin like the platform's admins, so without it they would reach
 * the shared catalogue, data feeds and corporate actions their owner cannot.
 *
 * A BROKER_ADMIN is the SUPER_ADMIN of its own broker: on the routes below it
 * passes the same role gates the SUPER_ADMIN does, and everything it reads or
 * writes is its broker's alone (its requests run in its tenant's context —
 * models/plugins/tenantScope). Anything NOT listed is refused: fail closed,
 * because a route forgotten here costs a broker a page, while a route
 * forgotten in a deny-list would let one broker change what every broker gets.
 *
 * Opened in Phase 3, now stored per broker: CMS pages and news; the footer,
 * knowledge base, service times, app download and economic-calendar
 * settings; system settings (its peer transfers, referral terms and chat
 * uploads — a broker's save leaves execution mode and the LP alone); its own
 * deposit payment details; the manager-delegation switch; its preferred
 * intake manager; its subscription plans, global alerts / bell
 * notifications and recommended markets (3e).
 * Opened in Phase 4: its exchange rates, payment methods and its own
 * payment gateway (Razorpay keys — its clients pay the broker).
 * Opened in Phase 5: its execution mode (system settings), its own LP
 * accounts, its account plans (fees, leverage, minimum deposits), its
 * leverage / volume windows on instruments.
 *
 * Closed (platform-wide):
 *   instruments (catalogue writes), corporate
 *   actions, execution / LP analytics, data feeds                     → platform
 *   the platform portfolio report                                     → platform
 *   hierarchy: the admin cap (the SUPER_ADMIN sets Tenant.limits)     → platform
 *
 * Paths are matched against req.originalUrl without its query string.
 */

const ANY = null;

// [methods (null = any), pattern]
const ALLOW = [
  // Signing in and out, 2FA, password, own profile.
  [ANY, /^\/api\/auth(\/|$)/],
  [ANY, /^\/api\/user(\/|$)/],

  // Reads the console needs for pickers and labels.
  [['GET'], /^\/api\/instruments(\/|$)/],
  [['GET'], /^\/api\/fx(\/|$)/],
  [['GET'], /^\/api\/cms(\/|$)/],
  [['GET'], /^\/api\/account-plans(\/|$)/],
  [['GET'], /^\/api\/subscriptions\/(plans|admin\/plans)$/],
  [['GET', 'POST'], /^\/api\/alerts\/(pending|[a-f0-9]{24}\/acknowledge)$/],

  // ── /api/admin — the broker's own people and money ──
  [ANY, /^\/api\/admin\/(admin-access|manager-access)(\/|$)/],
  [ANY, /^\/api\/admin\/dashboard(\/|$)/],
  [ANY, /^\/api\/admin\/users(\/|$)/],
  [ANY, /^\/api\/admin\/(withdrawals|deposits)(\/|$)/],
  [ANY, /^\/api\/admin\/withdrawal-methods\/[^/]+\/status$/],
  // …and the list those ids come from: without it the owner can never verify
  // a client's payout destination (withdrawals need a VERIFIED one).
  [['GET'], /^\/api\/admin\/withdrawal-methods$/],
  [ANY, /^\/api\/admin\/audit-log$/],
  [ANY, /^\/api\/admin\/reports(\/|$)/],
  [ANY, /^\/api\/admin\/support-tickets(\/|$)/],
  [ANY, /^\/api\/admin\/transfers(\/|$)/],
  [ANY, /^\/api\/admin\/partners(\/|$)/],
  [ANY, /^\/api\/admin\/copy-trading(\/|$)/],
  [ANY, /^\/api\/admin\/brokers\/(access\/users|catalogue)(\/|$)/],
  [ANY, /^\/api\/admin\/accounts(\/|$)/],
  [ANY, /^\/api\/admin\/exposure(\/|$)/],
  // Its own house rules (per-broker setting) and the reports on its clients.
  [ANY, /^\/api\/admin\/trading-rules(\/|$)/],
  // Its own research signals (Signal is tenant-scoped).
  [ANY, /^\/api\/admin\/signals(\/|$)/],

  // ── Phase 3: the broker's own content and settings (stored per broker) ──
  [ANY, /^\/api\/admin\/cms(\/|$)/],
  [['GET', 'PUT'], /^\/api\/admin\/system\/(settings|deposit-details)$/],
  [ANY, /^\/api\/subscriptions\/admin\/plans(\/|$)/],
  [ANY, /^\/api\/alerts\/admin(\/|$)/],
  [ANY, /^\/api\/admin\/recommended-markets(\/|$)/],

  // ── Phase 4: its own money — rates, rails, gateway ──
  [ANY, /^\/api\/admin\/fx\/(rates|payment-methods)(\/|$)/],
  [ANY, /^\/api\/admin\/payment-gateway$/],

  // ── Phase 5: its own book — execution mode (system settings, above) and
  //    the LP accounts its A-book is hedged at ──
  [ANY, /^\/api\/admin\/liquidity$/],
  [ANY, /^\/api\/account-plans\/admin(\/|$)/],
  // Its own leverage / volume windows on the shared instruments, and their
  // live volume (its clients'); the catalogue itself stays the platform's.
  [ANY, /^\/api\/admin\/instruments\/[^/]+\/(leverage|volume)-overrides$/],
  [ANY, /^\/api\/admin\/(leverage|volume)-overrides\/[^/]+$/],
  [['GET'], /^\/api\/admin\/instruments\/live-volume$/],

  // ── Other back-office modules ──
  [ANY, /^\/api\/order-management(\/|$)/],
  [ANY, /^\/api\/finance(\/|$)/],
  [ANY, /^\/api\/audit(\/|$)/],
  [ANY, /^\/api\/compliance(\/|$)/],
  [ANY, /^\/api\/hierarchy(\/|$)/],
  [ANY, /^\/api\/chat(\/|$)/],
  [['GET'], /^\/api\/reports(\/|$)/],
  [['GET'], /^\/api\/partner(\/|$)/],
  [ANY, /^\/api\/subscription-wallet\/admin(\/|$)/],
  [ANY, /^\/api\/bonus-wallet\/admin(\/|$)/],
  [['POST'], /^\/api\/subscriptions\/admin\/grant$/],
];

// Carve-outs inside allowed prefixes: platform-wide settings.
const DENY = [
  [['PUT', 'POST', 'PATCH', 'DELETE'], /^\/api\/hierarchy\/admins\/cap$/],
  [['PUT', 'POST', 'PATCH', 'DELETE'], /^\/api\/chat\/upload-config$/],
];

const hit = (rules, method, path) =>
  rules.some(([methods, re]) => (methods === ANY || methods.includes(method)) && re.test(path));

/** May a BROKER_ADMIN make this call? */
function brokerAdminMayCall(method, url) {
  const path = String(url || '').split('?')[0].replace(/\/+$/, '') || '/';
  const m = String(method || 'GET').toUpperCase();
  if (m === 'OPTIONS' || m === 'HEAD') return hit(ALLOW, 'GET', path);
  if (hit(DENY, m, path)) return false;
  return hit(ALLOW, m, path);
}

module.exports = { brokerAdminMayCall, ALLOW, DENY };
