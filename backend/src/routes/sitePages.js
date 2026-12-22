/**
 * The few pages this backend serves on a site's own domain.
 *
 * The web trading client was removed on 2026-11-26 — trading happens in the
 * mobile app. Emails still carry ordinary https links (an app scheme is not
 * clickable in most mail clients), so the backend answers them itself:
 *
 *   GET  /                 the site's name and its app download link(s)
 *   GET  any other page    the same, with a 404 (an old web-client link)
 *   GET  /verify-email     the verification email's link — verified on the spot
 *   GET  /reset-password   the (older) reset email's link — a new-password form
 *   POST /reset-password   that form, url-encoded; no JavaScript anywhere, so
 *                          the strict CSP stays as it is
 *
 * Same URLs the web client used, so links already sitting in inboxes keep
 * working. Resolved by Host like the API (middleware/resolveTenant): on a
 * broker's domain the page carries that broker's name and download links.
 */
const express = require('express');

const resolveTenant = require('../middleware/resolveTenant');
const { verifyEmailToken, resetPasswordWithToken } = require('../controllers/authController');
const logger = require('../utils/logger');

const router = express.Router();

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** This site's name: a broker's own, else the platform's footer brand. */
async function siteName(req) {
  try {
    const t = req.tenant;
    if (t && !t.isDefault) {
      const doc = await require('../models/Tenant').findById(t.id).select('name').lean();
      if (doc && doc.name) return doc.name;
    }
    const footer = (await require('../services/systemSettings.service').getSetting('footer.config')) || {};
    return footer.brand || 'TradeMaxPro';
  } catch (_) {
    return 'TradeMaxPro';
  }
}

const STYLE = `
  *{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
  background:#0f172a;color:#e2e8f0;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;padding:24px}
  main{width:100%;max-width:420px;background:#111827;border:1px solid #1f2937;border-radius:14px;padding:28px}
  .brand{font-weight:700;letter-spacing:.02em;color:#94a3b8;font-size:13px;text-transform:uppercase;margin-bottom:14px;
  display:flex;align-items:center;gap:10px}.brand .logo{border-radius:9px}
  h1{font-size:22px;margin:0 0 8px;color:#f8fafc}p{margin:0 0 14px;color:#cbd5e1}
  .ok{color:#4ade80}.err{color:#f87171}
  label{display:block;font-size:13px;color:#94a3b8;margin:12px 0 4px}
  input{width:100%;padding:11px 12px;border-radius:8px;border:1px solid #334155;background:#0b1220;color:#f8fafc;font-size:16px}
  button,.btn{display:inline-block;width:100%;margin-top:18px;padding:12px;border:0;border-radius:8px;background:#2563eb;
  color:#fff;font-weight:600;font-size:16px;text-align:center;text-decoration:none;cursor:pointer}
  .btn+.btn{margin-top:10px}.muted{font-size:13px;color:#64748b;margin-top:16px}`;

const send = async (req, res, { status = 200, title, body }) => {
  const name = await siteName(req);
  // The platform's own pages carry its logo; a broker's never do.
  const platform = !(req.tenant && !req.tenant.isDefault);
  const icon = platform ? '<link rel="icon" type="image/png" href="/brand/trademaxpro-icon.png">' : '';
  const logo = platform ? '<img class="logo" src="/brand/trademaxpro-icon.png" alt="" width="40" height="40">' : '';
  res.status(status)
    .set('Content-Type', 'text/html; charset=utf-8')
    .set('Cache-Control', 'no-store')
    .send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(title)} · ${esc(name)}</title>${icon}<style>${STYLE}</style></head>
<body><main><div class="brand">${logo}${esc(name)}</div>${body}</main></body></html>`);
};

const backToApp = '<p class="muted">You can close this page and return to the app.</p>';

// ── Landing page ──────────────────────────────────────────────────────
// A link the app shares still points at the site: a shared watchlist
// (/watchlist?share=CODE). With no web page behind it, the landing page shows
// the code so it can be pasted into the app instead of being lost.
// (Referral links — /register?ref=CODE — went with the Partner / IB program,
// which is switched off: config/features PARTNER_PROGRAM. Such a link now gets
// the plain landing page.)
const CODE_RE = /^[A-Za-z0-9_\-=+/.]{1,4000}$/;
const sharedCode = (req) => {
  const share = typeof req.query.share === 'string' ? req.query.share.trim() : '';
  if (share && /^\/watchlist\/?$/.test(req.path) && CODE_RE.test(share)) {
    return `<p>A watchlist was shared with you. In the app open Watchlist → <b>Import a list…</b> and paste this code:</p>
<p style="word-break:break-all;font-family:monospace;font-size:13px;background:#0b1220;border:1px solid #334155;border-radius:8px;padding:10px">${esc(share)}</p>`;
  }
  return '';
};

const landing = (status) => async (req, res, next) => {
  try {
    const { shownDownloadLinks } = require('../controllers/cmsPageController');
    const links = await shownDownloadLinks().catch(() => []);
    const buttons = links.length
      ? links.map((l) => `<a class="btn" href="${esc(l.url)}" rel="noopener">${esc(links.length > 1 ? l.label : 'Download the app')}${l.version ? ` · v${esc(l.version)}` : ''}</a>`).join('')
      : '<p class="muted">Ask your account manager for the app download link.</p>';
    const code = sharedCode(req);
    await send(req, res, {
      // A link the app shared is a real page, not a dead one.
      status: code ? 200 : status,
      title: 'Trading app',
      body: `<h1>Trade on the mobile app</h1>${code || '<p>Sign in with the Login ID and password your account manager sent you.</p>'}${buttons}`,
    });
  } catch (e) { next(e); }
};
router.get('/', resolveTenant, landing(200));

// ── Email verification link ───────────────────────────────────────────
router.get('/verify-email', resolveTenant, async (req, res, next) => {
  try {
    await verifyEmailToken(String(req.query.token || ''));
    await send(req, res, { title: 'Email verified', body: `<h1 class="ok">Email verified</h1><p>Your email address is confirmed.</p>${backToApp}` });
  } catch (e) {
    if (!e.statusCode || e.statusCode >= 500) return next(e);
    await send(req, res, {
      status: e.statusCode,
      title: 'Link not valid',
      body: `<h1 class="err">This link is not valid</h1><p>${esc(e.message)}.</p><p>Open the app and ask for a new verification email from your profile.</p>`,
    });
  }
});

// ── Password reset link (older emails; the app itself resets with a code) ──
const resetForm = (token, error) => `<h1>Choose a new password</h1>
${error ? `<p class="err">${esc(error)}</p>` : '<p>At least 8 characters.</p>'}
<form method="post" action="/reset-password" autocomplete="off">
  <input type="hidden" name="token" value="${esc(token)}">
  <label for="p1">New password</label><input id="p1" name="password" type="password" minlength="8" maxlength="128" required autocomplete="new-password">
  <label for="p2">Repeat it</label><input id="p2" name="confirm" type="password" minlength="8" maxlength="128" required autocomplete="new-password">
  <button type="submit">Set password</button>
</form>`;

router.get('/reset-password', resolveTenant, async (req, res, next) => {
  try {
    const token = String(req.query.token || '');
    if (!token) {
      return await send(req, res, { status: 400, title: 'Link not valid', body: '<h1 class="err">This link is not valid</h1><p>Use “Forgot password” in the app to get a reset code.</p>' });
    }
    await send(req, res, { title: 'Reset password', body: resetForm(token) });
  } catch (e) { next(e); }
});

router.post('/reset-password', resolveTenant, express.urlencoded({ extended: false, limit: '4kb' }), async (req, res, next) => {
  const token = String((req.body && req.body.token) || '');
  const password = String((req.body && req.body.password) || '');
  const confirm = String((req.body && req.body.confirm) || '');
  try {
    if (password !== confirm) {
      return await send(req, res, { status: 400, title: 'Reset password', body: resetForm(token, 'The two passwords do not match.') });
    }
    await resetPasswordWithToken(token, password);
    await send(req, res, { title: 'Password changed', body: `<h1 class="ok">Password changed</h1><p>Sign in to the app with your new password. Other devices were signed out.</p>${backToApp}` });
  } catch (e) {
    if (!e.statusCode || e.statusCode >= 500) {
      logger.error('sitePages: reset failed', { err: e.message });
      return next(e);
    }
    // A bad or expired token cannot be fixed on this form; a short password can.
    const tokenProblem = e.statusCode === 401 || e.statusCode === 404;
    await send(req, res, {
      status: e.statusCode,
      title: 'Reset password',
      body: tokenProblem
        ? `<h1 class="err">This link has expired</h1><p>${esc(e.message)}.</p><p>Use “Forgot password” in the app to get a reset code.</p>`
        : resetForm(token, e.message),
    });
  }
});

// ── Any other page of the old web client ─────────────────────────────
// Bookmarks, old emails and links in CMS content still point at web pages
// (/login, /wallet, /page/terms…). They get the landing page — with a 404
// status, so nothing indexes it as that page. The API keeps its JSON 404.
router.get(/^\/(?!api(\/|$)|admin(\/|$)|ws(\/|$)).*/, resolveTenant, landing(404));

module.exports = router;
