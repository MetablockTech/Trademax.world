const express = require('express');
const { requireFeature } = require('../middleware/tenantFeature');
const c = require('../controllers/walletController');
const { authenticate } = require('../middleware/auth');

console.log('[wallet routes] module loaded — controller has:', Object.keys(c).join(', '));

const router = express.Router();

// Public diagnostic ping — no auth, lists every registered wallet
// route. Use this in the browser to confirm the running server is
// actually serving THIS file:
//   http://localhost:5080/api/wallet/__routes
// 404 here → wallet router not mounted at all.
// Empty list → file loaded but no routes registered.
// Full list → the route exists; the 404 is something else (stale
// frontend bundle, typo in path, wrong process listening).
router.get('/__routes', (req, res) => {
  const list = router.stack
    .filter((l) => l.route)
    .map((l) => `${Object.keys(l.route.methods)[0].toUpperCase()} /api/wallet${l.route.path}`);
  res.json({ ok: true, count: list.length, routes: list });
});

// Request-trace middleware — prints every wallet request as it lands,
// before auth runs. Lets you see whether Express is matching the
// request to this router at all (vs falling through to notFound).
router.use((req, _res, next) => {
  console.log(`[wallet] ${req.method} ${req.originalUrl}`);
  next();
});

router.use(authenticate);

router.get('/balances', c.getBalances);
router.get('/deposit-details', c.depositDetails); // where to send money (admin-configured)
router.get('/ledger', c.getLedger);

// ── Verified withdrawal destinations ──────────────────────────────────
// A withdrawal names one of these by id; it never carries a destination.
// Every handler scopes its query by the authenticated userId, so one user's
// method id is simply not findable by another.
const wm = require('../controllers/withdrawalMethodController');
router.get   ('/withdrawal-methods',     wm.list);
router.post  ('/withdrawal-methods',     wm.create);
router.get   ('/withdrawal-methods/:id', wm.getOne);
router.delete('/withdrawal-methods/:id', wm.remove); // archives, never hard-deletes

// ── Multi-currency funding ────────────────────────────────────────────
// Currency lists and the price preview. `quote` is the SAME call the commit
// path uses, so the figure the user confirms is the figure that gets booked.
const fx = require('../controllers/fxController');
router.get('/fx/currencies', fx.listDisplayCurrencies);
router.put('/fx/display-currency', fx.setDisplayCurrency);
router.get('/fx/payment-methods', fx.listPaymentMethods);
router.post('/fx/quote', fx.quote);

router.post('/deposits', c.createDeposit);
router.get('/deposits', c.listDeposits);

// Razorpay deposit flow (alongside the manual screenshot method above):
//   create-order → user pays via Razorpay Checkout → verify → wallet credited
router.post('/razorpay/order', c.createRazorpayOrder);
router.post('/razorpay/verify', c.verifyRazorpayPayment);
// Webhook is authenticated by HMAC signature (not by JWT). Mounted on the
// public path below in server.js (this file requires auth on every route).

router.post('/withdrawals', c.requestWithdrawal);
router.get('/withdrawals', c.listWithdrawals);

router.post('/transfers', c.internalTransfer);
router.post('/convert', c.convertCurrency);

// Peer-to-peer transfer (Transfer Funds → Another User).
router.get ('/recipients/search',     c.searchTransferRecipients);
router.get ('/transfer-user/settings', c.getUserTransferSettings);
// Money leaving this user — closed with the broker's wallet switch.
router.post('/transfer-user',          requireFeature('wallet'), c.transferToUser);

console.log('[wallet routes] registered:', router.stack.filter(l => l.route).map(l => `${Object.keys(l.route.methods)[0].toUpperCase()} ${l.route.path}`).join(', '));

module.exports = router;
module.exports.razorpayWebhookHandler = c.razorpayWebhook;
