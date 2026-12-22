/**
 * The platform's public site URL — where emailed links point and where the
 * backend serves its few HTML pages (routes/sitePages: the landing page,
 * verify-email, reset-password). A white-label broker's links use its own
 * domain instead (tenantService.siteFor).
 *
 * PUBLIC_URL, else CLIENT_URL — the name it had while a web trading client
 * lived at that address (removed 2026-11-26; trading is in the mobile app) —
 * else this backend on localhost.
 */
module.exports = function publicUrl() {
  const raw = process.env.PUBLIC_URL || process.env.CLIENT_URL || `http://localhost:${process.env.PORT || 5080}`;
  return String(raw).replace(/\/+$/, '');
};
