const express = require('express');
const c = require('../controllers/chatController');
const { authenticate } = require('../middleware/auth');
const { ROLES } = require('../config/constants');
const { AppError } = require('../utils/errors');
const { effectivePermissions } = require('../config/managerPermissions');

const router = express.Router();
router.use(authenticate);

// A MANAGER answers their clients' chats only with SUPPORT_TICKETS switched on
// (Manager Access Control) — enforced here, not only by hiding the page. The
// conversations themselves are scoped to the manager's own clients in
// chatService. Clients (USER) and admins are unaffected.
const managerSupport = (req, res, next) => {
  if (!req.user || req.user.role !== ROLES.MANAGER) return next();
  if (effectivePermissions(req.user.managerPermissions).SUPPORT_TICKETS) return next();
  return next(new AppError('This module is disabled for your account', 403, 'PERMISSION_DENIED'));
};

// Effective file-upload limits for the caller's role (composer hints + validation).
router.get('/upload-config', c.uploadConfig);

// User-facing: my conversation with my assigned manager.
router.get('/conversation', c.myConversation);

// Manager / SuperAdmin: list conversations (scoped server-side).
router.get('/conversations', managerSupport, c.listConversations);

// Manager / SuperAdmin: start (or reopen) a chat with an assigned user.
router.post('/conversations/open', managerSupport, c.openConversation);

// Shared (authorized inside the service per-conversation).
router.get('/conversations/:id/messages', managerSupport, c.getMessages);
router.post('/conversations/:id/messages', managerSupport, c.postMessage);
router.post('/conversations/:id/seen', managerSupport, c.postSeen);
router.post('/conversations/:id/typing', managerSupport, c.postTyping);

module.exports = router;
