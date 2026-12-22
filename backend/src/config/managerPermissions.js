/**
 * Manager Access Control — permission catalog (single source of truth).
 *
 * Super Admin (and optionally delegated Admins) toggle these per manager.
 * The catalog is exposed to the admin app via GET /admin/manager-access/meta
 * so the UI never hard-codes the list. `route` (when present) is the admin-app
 * path the permission gates; backend enforcement uses `requireManagerPermission`.
 */
// Every entry is a real manager feature, enforced on the SERVER and scoped to
// the manager's own clients (user.managerId) — never another manager's or the
// whole platform's data:
//   USER_MANAGEMENT    My Users: list, open a client, reset a password
//                      (routes/hierarchy.js)
//   DEPOSITS           Add funds to an own client's live account — the
//                      welcome message's "Contact your Manager to add funds"
//                      (POST /hierarchy/clients/:id/add-funds). The admin
//                      Deposits page (platform deposit requests) stays admin-only.
//   ORDERS_MANAGEMENT  Orders: own clients' orders/positions, view + SL/TP
//                      (routes/adminOrders.js; scope in adminOrdersController)
//   REPORTS            Trade report of own clients' trades, counterparty
//                      blanked (GET /hierarchy/reports/trades)
//   AUDIT_LOGS         The manager's own actions (GET /hierarchy/audit-log)
//   SUPPORT_TICKETS    Support chats with own clients (routes/chat.js;
//                      scope in chatService)
// WITHDRAWALS was removed: approving a payout is the finance desk's job and
// the admin flow behind it is platform-wide — it never worked for a manager.
// A stored WITHDRAWALS override is simply ignored (effectivePermissions).
const MANAGER_PERMISSIONS = [
  { key: 'USER_MANAGEMENT',     label: 'User Management',     route: '/my-users' },
  { key: 'DEPOSITS',            label: 'Add Funds (own clients)', route: '/my-users' },
  { key: 'ORDERS_MANAGEMENT',   label: 'Orders Management',   route: '/orders' },
  { key: 'REPORTS',             label: 'Trade Reports (own clients)', route: '/reports' },
  { key: 'AUDIT_LOGS',          label: 'Audit Log (own actions)', route: '/audit' },
  { key: 'SUPPORT_TICKETS',     label: 'Support Chats',       route: '/support-chats' },
];

const PERMISSION_KEYS = MANAGER_PERMISSIONS.map((p) => p.key);

// Baseline for a manager with nothing configured yet — only Support is ON. Everything else is OFF until a Super Admin (or delegated
// Admin) grants it.
const DEFAULT_MANAGER_PERMISSIONS = {
  SUPPORT_TICKETS: true,
};

// Resolve the effective permission map for a manager (defaults + stored
// overrides), always returning every key as an explicit boolean.
function effectivePermissions(stored) {
  const map = stored && typeof stored === 'object'
    ? (typeof stored.get === 'function' ? Object.fromEntries(stored) : stored)
    : {};
  const out = {};
  for (const k of PERMISSION_KEYS) {
    out[k] = k in map ? !!map[k] : !!DEFAULT_MANAGER_PERMISSIONS[k];
  }
  return out;
}

module.exports = { MANAGER_PERMISSIONS, PERMISSION_KEYS, DEFAULT_MANAGER_PERMISSIONS, effectivePermissions };
