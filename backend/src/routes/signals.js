/**
 * /api/signals — Signals & Research for clients (any signed-in user; a
 * broker's clients see that broker's signals only — Signal is tenant-scoped).
 * The desk's side lives under /api/admin/signals (routes/admin.js).
 */
const express = require('express');
const c = require('../controllers/signalController');
const { authenticate } = require('../middleware/auth');

const router = express.Router();

router.use(authenticate);

router.get('/', c.clientList);
router.get('/stats', c.clientStats);
router.get('/technicals/:symbol', c.technicalsFor);

module.exports = router;
