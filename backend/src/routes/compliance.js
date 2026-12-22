const express = require('express');
const c = require('../controllers/complianceController');
const { authenticate, requireAdmin } = require('../middleware/auth');
const { requireFeature } = require('../middleware/tenantFeature');

const router = express.Router();

// All require auth
router.use(authenticate);

// KYC documents (multi-file upload as base64)
// The KYC upload the apps actually use — closed with the broker's kyc switch,
// like POST /api/user/kyc (a broker that does not run KYC here takes no documents).
router.post('/kyc/documents', requireFeature('kyc'), express.json({ limit: '15mb' }), c.uploadKycDocument);
router.get('/kyc/documents', c.listKycDocuments);

// Admin: stream a KYC file for review
router.get('/kyc/documents/:id/file', requireAdmin, c.streamKycFile);

// Withdrawal whitelist
router.get('/whitelist', c.listWhitelist);
router.post('/whitelist', c.addWhitelistEntry);
router.delete('/whitelist/:id', c.removeWhitelistEntry);

// Affiliate program — part of the Partner / IB program, which is off
// platform-wide by default (config/features); unmounted while off.
if (require('../config/features').PARTNER_PROGRAM) {
  router.get('/affiliate/summary', c.affiliateSummary);
  router.get('/affiliate/commissions', c.affiliateCommissions);
}

module.exports = router;
