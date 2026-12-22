/**
 * /api/algo — joining a trading account to Algorooms.
 *
 *   POST   /exchange      Algorooms' server swaps SSO token → ALGO token (public)
 *   GET    /status        is the Algo button on for this site?          (user)
 *   GET    /sso           mint the SSO URL for ?accountId&symbol        (user)
 *   GET    /me            the linked account, as the ALGO token sees it (algo)
 *   GET    /resolve       Algorooms contract → this platform's symbol   (algo/user)
 *   GET    /links         my Algorooms connections                      (user)
 *   DELETE /links/:id     revoke one — the strategy engine stops at once (user)
 *
 * The broker's `algo` feature switch gates everything but the exchange,
 * which is reached only with a token this server minted while the switch
 * was on.
 */
const express = require('express');
const rateLimit = require('express-rate-limit');
const c = require('../controllers/algoController');
const { authenticate } = require('../middleware/auth');
const { requireFeature } = require('../middleware/tenantFeature');

const router = express.Router();

const exchangeLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: Number(process.env.RATE_LIMIT_ALGO_EXCHANGE_PER_MIN) || 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: { code: 'RATE_LIMITED', message: 'Too many sign-in attempts, slow down.' } },
});

router.post('/exchange', exchangeLimiter, c.exchange);

router.use(authenticate, requireFeature('algo'));
router.get('/status', c.status);
router.get('/sso', c.sso);
router.get('/me', c.me);
router.get('/resolve', c.resolve);
router.get('/links', c.links);
router.delete('/links/:id', c.revoke);

module.exports = router;
