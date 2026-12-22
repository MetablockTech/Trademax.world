/**
 * /api/admin/tenants — the SUPER_ADMIN's Brokers page.
 *
 * Platform authority: SUPER_ADMIN only. Not the role-equivalence a
 * BROKER_ADMIN gets elsewhere (requireRole lets a BROKER_ADMIN through where
 * SUPER_ADMIN is listed) — a broker must never see or create other brokers,
 * so this gate checks the role exactly. config/brokerAdminAccess does not
 * list these paths either.
 */
const express = require('express');

const { authenticate, requireAdmin } = require('../middleware/auth');
const { isPlatformAdmin } = require('../utils/roles');
const { AppError } = require('../utils/errors');
const c = require('../controllers/tenantController');

const router = express.Router();

const platformOnly = (req, res, next) =>
  (isPlatformAdmin(req.user) ? next() : next(new AppError('Super Admin only', 403, 'FORBIDDEN')));

router.use(authenticate, requireAdmin, platformOnly);

router.get('/', c.list);
router.post('/', c.create);
router.get('/:id', c.get);
router.put('/:id', c.update);
router.post('/:id/status', c.setStatus);
router.get('/:id/domain-status', c.domainStatus);

module.exports = router;
