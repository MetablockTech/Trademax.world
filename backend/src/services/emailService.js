const nodemailer = require('nodemailer');

/**
 * Email service. Uses SMTP credentials from .env if configured,
 * otherwise logs emails to the console in dev so flows can be tested
 * without external dependencies.
 *
 * To wire a real provider in production, point SMTP_* env vars at
 * SendGrid / SES / Mailgun / your SMTP host.
 */

let transporter = null;
let mode = 'console'; // 'brevo' | 'smtp' | 'console'

const initEmail = () => {
  // Priority: Brevo HTTP API → SMTP relay → console (dev). Brevo's transactional
  // API only needs an API key (no SMTP login) and avoids outbound-SMTP-port
  // blocks common on cloud hosts.
  // EMAIL_TRANSPORT=console forces the log, whatever else is configured — for
  // tests and staging that share a .env with real credentials.
  if (String(process.env.EMAIL_TRANSPORT || '').toLowerCase() === 'console') {
    mode = 'console';
    console.log('[Email] EMAIL_TRANSPORT=console - emails will be logged to console');
    return;
  }
  if (process.env.BREVO_API_KEY) {
    mode = 'brevo';
    console.log('[Email] Brevo API transport configured');
    return;
  }
  if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
    transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      secure: Number(process.env.SMTP_PORT || 587) === 465,
      auth: {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS,
      },
    });
    mode = 'smtp';
    console.log('[Email] SMTP transport configured:', process.env.SMTP_HOST);
  } else {
    mode = 'console';
    console.log('[Email] No email provider configured - emails will be logged to console');
  }
};

// Parse EMAIL_FROM ("Name <email@x>" or bare "email@x") into Brevo's sender shape.
const parseFrom = (from) => {
  const m = /^\s*"?([^"<]*)"?\s*<([^>]+)>\s*$/.exec(from || '');
  if (m) return { name: (m[1] || '').trim() || 'TradeMaxPro', email: m[2].trim() };
  return { name: 'TradeMaxPro', email: (from || '').trim() };
};

// Brevo transactional email API. The sender MUST be a Brevo-verified sender or a
// verified domain, else Brevo returns 400 — set EMAIL_FROM (or BREVO_SENDER_EMAIL)
// accordingly.
const sendViaBrevo = async ({ from, to, subject, html, text, senderName }) => {
  const parsed = parseFrom(from);
  const sender = {
    name: senderName || process.env.BREVO_SENDER_NAME || parsed.name,
    email: process.env.BREVO_SENDER_EMAIL || parsed.email,
  };
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 10000);
  try {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': process.env.BREVO_API_KEY,
        'Content-Type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        sender,
        to: [{ email: to }],
        subject,
        htmlContent: html,
        textContent: text || stripHtml(html),
      }),
      signal: ctl.signal,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      console.error(`[Email] Brevo send failed: HTTP ${res.status} ${body}`);
      return;
    }
    console.log(`[Email] Sent via Brevo: "${subject}" -> ${to}`);
  } catch (e) {
    console.error('[Email] Brevo send error:', e.message);
  } finally {
    clearTimeout(t);
  }
};

// Text that came from an admin (a broker's name) inside HTML.
const escapeHtml = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// …and inside a header (subject, sender name): one line, no quotes or angle brackets.
const headerSafe = (v) => String(v).replace(/[\r\n"<>]+/g, ' ').trim();

/**
 * Every email carries the identity of the site its recipient belongs to:
 * {{BRAND}} and {{SITE_URL}} in a subject or body are filled from the
 * recipient's white-label broker — `tenantId` (pass the user's; emails are
 * not unique across brokers, so the address cannot tell), else the
 * request's broker — or the platform. A broker's client gets its broker's
 * name, and links to its broker's domain (the only one it can sign in on).
 * The sending ADDRESS stays the platform's verified one (SPF / DKIM); only
 * the display name changes.
 */
const send = async ({ to, subject, html, text, tenantId }) => {
  let site = null;
  try { site = await require('./tenantService').siteFor(tenantId); } catch (_) { /* platform below */ }
  if (!site) site = { name: 'TradeMaxPro', url: require('../utils/publicUrl')(), isPlatform: true };
  const fill = (v, safe) => (v == null ? v : String(v).split('{{BRAND}}').join(safe(site.name)).split('{{SITE_URL}}').join(site.url));
  subject = fill(subject, headerSafe);
  html = fill(html, escapeHtml);
  text = fill(text, (x) => x);

  const baseFrom = process.env.EMAIL_FROM || 'no-reply@forexmt5.local';
  const senderName = site.isPlatform ? null : headerSafe(site.name);
  const from = senderName ? `"${senderName}" <${parseFrom(baseFrom).email}>` : baseFrom;
  if (mode === 'brevo') {
    return sendViaBrevo({ from, to, subject, html, text, senderName });
  }
  if (mode === 'smtp' && transporter) {
    try {
      await transporter.sendMail({ from, to, subject, html, text: text || stripHtml(html) });
      console.log(`[Email] Sent: "${subject}" -> ${to}`);
    } catch (e) {
      console.error('[Email] SMTP send failed:', e.message);
    }
  } else {
    console.log('\n========== EMAIL (console mode) ==========');
    console.log(`To:      ${to}`);
    console.log(`From:    ${from}`);
    console.log(`Subject: ${subject}`);
    console.log('---');
    console.log(text || stripHtml(html));
    // The text drops the anchors; a developer needs the links themselves.
    const links = String(html || '').match(/href="[^"]+"/g) || [];
    if (links.length) console.log(`Links:   ${links.map((h) => h.slice(6, -1)).join('  ')}`);
    console.log('==========================================\n');
  }
};

const stripHtml = (html = '') => html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

// =============== Templates ===============
const tpl = (title, body) => `
<!DOCTYPE html>
<html><body style="margin:0;background:#0a0e13;font-family:Segoe UI,Roboto,sans-serif;color:#e5e7eb;">
  <div style="max-width:600px;margin:0 auto;padding:40px 20px;">
    <div style="background:#121821;border:1px solid #222a36;border-radius:12px;padding:32px;">
      <div style="display:flex;align-items:center;margin-bottom:24px;">
        <span style="display:inline-block;width:32px;height:32px;background:#2dd4bf;color:#0a0e13;border-radius:6px;text-align:center;line-height:32px;font-weight:bold;margin-right:10px;">▲</span>
        <span style="font-size:18px;font-weight:bold;color:#fff;">{{BRAND}}</span>
      </div>
      <h1 style="font-size:22px;color:#fff;margin:0 0 16px;">${title}</h1>
      <div style="font-size:14px;line-height:1.6;color:#d1d5db;">${body}</div>
      <p style="font-size:12px;color:#6b7280;margin-top:32px;border-top:1px solid #222a36;padding-top:16px;">
        {{BRAND}} &middot; This is an automated message. Please do not reply.
      </p>
    </div>
  </div>
</body></html>
`;

const sendWelcome = ({ to, tenantId, firstName }) =>
  send({
    to,
    tenantId,
    subject: 'Welcome to {{BRAND}}',
    html: tpl(
      `Welcome${firstName ? ', ' + firstName : ''}!`,
      `<p>Your account is ready. We've set up a Demo account with $10,000 of virtual funds and an empty Live account.</p>
       <p>To start trading on the Live account, complete KYC verification first.</p>`
    ),
  });

const sendPasswordReset = ({ to, tenantId, resetToken, baseUrl }) => {
  const link = `${baseUrl || '{{SITE_URL}}'}/reset-password?token=${resetToken}`;
  return send({
    to,
    tenantId,
    subject: 'Password reset request',
    html: tpl(
      'Reset your password',
      `<p>We received a request to reset your password. Click the link below within 30 minutes:</p>
       <p><a href="${link}" style="background:#2dd4bf;color:#0a0e13;padding:10px 20px;border-radius:6px;text-decoration:none;font-weight:bold;">Reset Password</a></p>
       <p style="font-size:12px;color:#9ca3af;">If you didn't request this, ignore this email — your password won't change.</p>`
    ),
  });
};

// Forgot-password 6-digit OTP (primary reset channel).
const sendPasswordResetOtp = ({ to, tenantId, otp }) =>
  send({
    to,
    tenantId,
    subject: 'Reset Your Password',
    html: tpl(
      'Reset your password',
      `<p>Your verification code is:</p>
       <div style="font-size:34px;font-weight:bold;letter-spacing:10px;color:#fff;background:#0a0e13;border:1px solid #222a36;border-radius:8px;padding:18px;text-align:center;margin:18px 0;font-family:monospace;">${otp}</div>
       <p>This code expires in 10 minutes.</p>
       <p style="font-size:12px;color:#9ca3af;">If you did not request this reset, please ignore this email.</p>`
    ),
    text: `Your verification code is: ${otp}\n\nThis code expires in 10 minutes.\n\nIf you did not request this reset, please ignore this email.`,
  });

const sendWithdrawalAlert = ({ to, tenantId, amount, currency, status, destination }) =>
  send({
    to,
    tenantId,
    subject: `Withdrawal ${status.toLowerCase()}: ${amount} ${currency}`,
    html: tpl(
      `Withdrawal ${status}`,
      `<p>Your withdrawal of <b>${amount} ${currency}</b> has been <b>${status}</b>.</p>
       <p>Destination: <code>${destination || 'n/a'}</code></p>
       <p>If you didn't authorize this, contact support immediately.</p>`
    ),
  });

const sendMarginCallAlert = ({ to, tenantId, accountNumber, marginLevel }) =>
  send({
    to,
    tenantId,
    subject: `⚠️ Margin call on ${accountNumber}`,
    html: tpl(
      'Margin Call',
      `<p>Account <b>${accountNumber}</b> margin level has dropped to <b>${Number(marginLevel).toFixed(1)}%</b>.</p>
       <p>Contact your Manager to add funds, or close positions, to avoid an automatic square-off.</p>`
    ),
  });

const sendKycReviewed = ({ to, tenantId, decision, reason }) =>
  send({
    to,
    tenantId,
    subject: `KYC ${decision === 'APPROVED' ? 'approved' : 'rejected'}`,
    html: tpl(
      `KYC ${decision === 'APPROVED' ? 'Approved' : 'Rejected'}`,
      decision === 'APPROVED'
        ? `<p>Congratulations! Your KYC verification has been approved. You can now trade on your Live account.</p>`
        : `<p>Your KYC submission was rejected.</p><p>Reason: <i>${reason || 'Documents insufficient'}</i></p><p>Please re-submit with valid documents.</p>`
    ),
  });

const sendLoginAlert = ({ to, tenantId, ip, userAgent }) =>
  send({
    to,
    tenantId,
    subject: 'New login to your account',
    html: tpl(
      'New login detected',
      `<p>Your account was accessed from a new device:</p>
       <ul><li>IP: ${ip}</li><li>Device: ${userAgent}</li></ul>
       <p>If this wasn't you, change your password and revoke active sessions in the Profile page.</p>`
    ),
  });

const sendVerifyEmail = ({ to, tenantId, token, baseUrl }) => {
  const link = `${baseUrl || '{{SITE_URL}}'}/verify-email?token=${token}`;
  return send({
    to,
    tenantId,
    subject: 'Verify your email address',
    html: tpl(
      'Verify your email',
      `<p>Welcome to {{BRAND}}! Click below to verify your email address:</p>
       <p><a href="${link}" style="background:#2dd4bf;color:#0a0e13;padding:10px 20px;border-radius:6px;text-decoration:none;font-weight:bold;">Verify Email</a></p>
       <p style="font-size:12px;color:#9ca3af;">This link expires in 24 hours. If you didn't create an account, ignore this email.</p>`
    ),
  });
};

const sendPriceAlert = ({ to, tenantId, symbol, direction, targetPrice, currentPrice }) =>
  send({
    to,
    tenantId,
    subject: `Price alert: ${symbol} ${direction.toLowerCase()} ${targetPrice}`,
    html: tpl(
      'Price alert triggered',
      `<p><b>${symbol}</b> is now <b>${direction.toLowerCase()} ${targetPrice}</b>.</p>
       <p>Current price: <b>${currentPrice}</b></p>
       <p><a href="{{SITE_URL}}/trade?symbol=${symbol}" style="color:#2dd4bf;">Open chart</a></p>`
    ),
  });

/** A TradingView-style alert fired (services/alertEngine). Title and message are user text. */
const sendAlertTriggered = ({ to, tenantId, symbol, title, message }) =>
  send({
    to,
    tenantId,
    subject: `Alert: ${String(title).slice(0, 120)}`,
    html: tpl(
      'Alert triggered',
      `<p><b>${escapeHtml(title)}</b></p>
       <p>${escapeHtml(message || '')}</p>
       <p><a href="{{SITE_URL}}/trade?symbol=${encodeURIComponent(symbol)}" style="color:#2dd4bf;">Open chart</a></p>`
    ),
  });

const sendBackupCodes = ({ to, tenantId, codes }) =>
  send({
    to,
    tenantId,
    subject: '2FA backup codes',
    html: tpl(
      'Save these backup codes',
      `<p>Use these codes if you lose access to your authenticator app. Each code can be used once.</p>
       <pre style="background:#0a0e13;padding:16px;border-radius:6px;font-family:monospace;color:#2dd4bf;font-size:14px;line-height:1.8;">${codes.join('\n')}</pre>
       <p style="font-size:12px;color:#9ca3af;">Store these somewhere safe (password manager, printed copy). They will not be shown again.</p>`
    ),
  });

module.exports = {
  initEmail,
  send,
  sendWelcome,
  sendPasswordReset,
  sendPasswordResetOtp,
  sendWithdrawalAlert,
  sendMarginCallAlert,
  sendKycReviewed,
  sendLoginAlert,
  sendVerifyEmail,
  sendPriceAlert,
  sendAlertTriggered,
  sendBackupCodes,
};
