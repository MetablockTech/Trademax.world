/**
 * CMS Pages — public read endpoints + admin management.
 *
 * Public:  footer links, page-by-slug (visibility + view tracking).
 * Admin:   list (incl. drafts), get-by-id (preview), create, update,
 *          publish/unpublish, reorder (drag & drop), delete.
 */
const QRCode = require('qrcode');
const CmsPage = require('../models/CmsPage');
const { AuditLog } = require('../models');
const { sendSuccess, asyncHandler, AppError } = require('../utils/errors');
const { uniqueSlug, sanitizeHtml } = require('../utils/cms');
const systemSettings = require('../services/systemSettings.service');
const brandColors = require('../services/brandColors');

const PUBLIC_CACHE = 'public, max-age=60, stale-while-revalidate=120';

async function audit(req, action, targetId, metadata = {}) {
  try {
    if (!AuditLog) return;
    await AuditLog.create({
      actorId: req.userId, actorRole: req.user?.role, action,
      targetType: 'CMS_PAGE', targetId: targetId != null ? String(targetId) : undefined,
      metadata, ip: req.ip, userAgent: req.headers['user-agent'],
    });
  } catch (_) { /* non-fatal */ }
}

/* ───────────────────────── PUBLIC ───────────────────────── */

// Footer links + footer config (brand / address / socials / copyright). Links
// carry their column group so the client renders a multi-column footer.
const footerLinks = asyncHandler(async (req, res) => {
  const lang = req.query.lang || 'en';
  const [pages, config] = await Promise.all([
    CmsPage.find({ status: 'PUBLISHED', showInFooter: true, language: lang })
      .select('slug title footerLabel footerColumn openInNewTab order visibility')
      .sort({ order: 1, title: 1 }).lean(),
    systemSettings.getSetting('footer.config'),
  ]);
  const links = pages.map((p) => ({
    slug: p.slug,
    label: p.footerLabel || p.title,
    href: `/page/${p.slug}`,
    column: p.footerColumn || 'Company',
    openInNewTab: !!p.openInNewTab,
    authOnly: p.visibility === 'AUTH',
  }));
  // A broker that has not named its footer yet shows its own name — never the platform's.
  const cfg = { ...(config || {}) };
  const broker = require('../context/tenantContext').currentBroker();
  if (broker && !cfg.brand) cfg.brand = broker.name;
  // The colours in force: this site's own, else its Tenant.branding, else '' (default palette).
  Object.assign(cfg, await brandColors.siteColors(config));
  res.set('Cache-Control', PUBLIC_CACHE);
  sendSuccess(res, { links, config: cfg });
});

// Admin: read the footer config (brand / address / socials / copyright /
// colours). `inheritedColors` is what a blank colour falls back to (the
// broker's Tenant.branding), so the form can say which colour is in force.
const getFooterConfig = asyncHandler(async (req, res) => {
  const cfg = { ...((await systemSettings.getSetting('footer.config')) || {}) };
  for (const k of brandColors.COLOR_KEYS) cfg[k] = brandColors.cleanColor(cfg[k]);
  sendSuccess(res, { ...cfg, inheritedColors: await brandColors.inheritedColors() });
});

/** A colour field of the footer form: '#RRGGBB' (upper-cased) or '' — anything else is refused. */
const colorField = (input, current, key) => {
  if (input === undefined) return brandColors.cleanColor(current);
  const v = brandColors.normaliseColor(input);
  if (v === null) {
    throw new AppError(`${brandColors.COLOR_LABELS[key]} must be a hex colour like #1E63E9, or blank for the default`, 400, 'BAD_COLOR');
  }
  return v;
};

// Admin: update the footer config.
const setFooterConfig = asyncHandler(async (req, res) => {
  const b = req.body || {};
  const cur = (await systemSettings.getSetting('footer.config')) || {};
  const next = {
    brand:     b.brand     !== undefined ? String(b.brand)     : (cur.brand || ''),
    logoUrl:   b.logoUrl   !== undefined ? String(b.logoUrl)   : (cur.logoUrl || ''),
    primaryColor:   colorField(b.primaryColor, cur.primaryColor, 'primaryColor'),
    secondaryColor: colorField(b.secondaryColor, cur.secondaryColor, 'secondaryColor'),
    tagline:   b.tagline   !== undefined ? String(b.tagline)   : (cur.tagline || ''),
    address:   b.address   !== undefined ? String(b.address)   : (cur.address || ''),
    copyright: b.copyright !== undefined ? String(b.copyright) : (cur.copyright || ''),
    socials:   { ...(cur.socials || {}), ...(b.socials || {}) },
    customSocials: Array.isArray(b.customSocials)
      ? b.customSocials
          .map((c) => ({ label: String(c.label || '').slice(0, 40), url: String(c.url || ''), icon: String(c.icon || '') }))
          .filter((c) => c.url)
      : (cur.customSocials || []),
  };
  await systemSettings.setSetting('footer.config', next, req.userId);
  await audit(req, 'CMS_FOOTER_CONFIG_UPDATE', null, { primaryColor: next.primaryColor, secondaryColor: next.secondaryColor });
  sendSuccess(res, next);
});

// ── Economic calendar (admin-managed events + show/hide toggle) ──────────
// Stored in systemSettings under 'economic.config' as { enabled, events }. The
// client MERGES these admin events with its own generated global schedule, so
// the built-in events keep showing unless the admin turns the section off
// (enabled=false).
const _normEconEvents = (arr) => (Array.isArray(arr) ? arr : [])
  .map((e) => ({
    id:        String(e.id || `adm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`),
    date:      e.date ? new Date(e.date).toISOString() : null,
    country:   String(e.country || '').slice(0, 4).toUpperCase(),
    currency:  String(e.currency || '').slice(0, 6).toUpperCase(),
    impact:    ['high', 'medium', 'low'].includes(String(e.impact)) ? e.impact : 'medium',
    event:     String(e.event || e.name || '').slice(0, 120),
    previous:  e.previous === '' || e.previous == null ? null : Number(e.previous),
    consensus: e.consensus === '' || e.consensus == null ? null : Number(e.consensus),
    forecast:  e.forecast === '' || e.forecast == null ? null : Number(e.forecast),
    actual:    e.actual === '' || e.actual == null ? null : Number(e.actual),
    unit:      String(e.unit || '').slice(0, 8),
  }))
  .filter((e) => e.date && e.event);

// Public: enabled flag + admin events (client merges with its generated set).
const economicCalendar = asyncHandler(async (req, res) => {
  const cfg = (await systemSettings.getSetting('economic.config')) || {};
  res.set('Cache-Control', PUBLIC_CACHE);
  sendSuccess(res, { enabled: cfg.enabled !== false, events: _normEconEvents(cfg.events) });
});

// Admin: read the economic-calendar config.
const getEconomicConfig = asyncHandler(async (req, res) => {
  const cfg = (await systemSettings.getSetting('economic.config')) || {};
  sendSuccess(res, { enabled: cfg.enabled !== false, events: _normEconEvents(cfg.events) });
});

// Admin: replace the economic-calendar config ({ enabled, events }).
const setEconomicConfig = asyncHandler(async (req, res) => {
  const b = req.body || {};
  const next = { enabled: b.enabled !== false, events: _normEconEvents(b.events).slice(0, 200) };
  await systemSettings.setSetting('economic.config', next, req.userId);
  await audit(req, 'CMS_ECONOMIC_CALENDAR_UPDATE', null, { count: next.events.length, enabled: next.enabled });
  sendSuccess(res, next);
});

// ── Knowledge base (admin-managed help articles + optional video) ────────
// Stored in systemSettings under 'kb.config' as { articles }. The client MERGES
// these with its built-in default FAQ set, so both show together. Each article
// may carry a `videoUrl` (YouTube/Vimeo/mp4) rendered in the card.
const _normKbArticles = (arr) => (Array.isArray(arr) ? arr : [])
  .map((a) => ({
    id:       String(a.id || `kb-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`),
    tag:      String(a.tag || 'General').slice(0, 40),
    q:        String(a.q || a.question || '').slice(0, 200),
    a:        String(a.a || a.answer || '').slice(0, 4000),
    link:     String(a.link || '').slice(0, 300),
    videoUrl: String(a.videoUrl || '').slice(0, 500),
  }))
  .filter((a) => a.q && a.a);

// The starter articles. They used to be hardcoded in the web client's
// Helpdesk and merged in front of the admin's, so the admin could neither
// edit nor remove them and every new client app needed its own copy. They
// live here now, as the knowledge base's initial content — editable and
// removable from Admin → Knowledge Base like any other article. Stable ids,
// so an edit replaces the article rather than adding a second one.
const DEFAULT_KB_ARTICLES = [
  { id: 'kb-default-withdrawals', tag: 'Funds', link: '/wallet', q: 'How long do withdrawals take?',
    a: 'UPI: ≤ 2 hours. Bank transfer: 1 business day. Crypto: ~30 minutes once admin approves. High-value (>10 lakh) needs two-admin approval — adds 24h.' },
  { id: 'kb-default-closing', tag: 'Trading', link: '/trade', q: 'Why is my position showing in CLOSING status?',
    a: 'You (or the worker) submitted a close order; engine is matching it. Auto-resolves in seconds. If it sticks for >30s, the engine likely failed — try the Close button again.' },
  { id: 'kb-default-margin', tag: 'Trading', q: 'How is margin calculated?',
    a: 'margin = (quantity × price) ÷ leverage. Locked at order placement, released when the position closes. Settlement = margin + PnL − fee.' },
  { id: 'kb-default-margin-call', tag: 'Risk', link: '/wallet', q: 'What does Margin Call mean?',
    a: 'When equity / used margin × 100 ≤ 80% you get a Margin Call notification. At ≤ 50% (Stop Out level), the broker auto-liquidates your largest losing position until equity recovers.' },
  { id: 'kb-default-kyc', tag: 'Account', link: '/profile', q: 'KYC rejected — what to do?',
    a: 'Re-upload clearer photos with all four corners visible, no glare, and matching name across documents. The rejection note tells you the specific issue.' },
  { id: 'kb-default-disabled', tag: 'Trading', link: '/trade', q: 'Why is BUY/SELL disabled in the order form?',
    a: 'Likely insufficient free margin, or the instrument is paused (check Mode badge). KYC must be APPROVED for live trading; demo accounts always work.' },
  // (The IB / referral-commissions starter went with the Partner / IB
  // program, which is switched off — config/features PARTNER_PROGRAM.)
  { id: 'kb-default-chart', tag: 'Technical', q: 'My chart shows "Loading…" forever',
    a: 'Backend likely lost DB connection or your session expired. Check Wallets — if it loads, refresh Trade. If both fail, log out and back in.' },
];

// What users see. Until an admin first saves the knowledge base, that is the
// starter articles followed by anything saved before they moved here —
// exactly what the web showed. The first save stores the whole list with
// `seeded: true`, and from then on the stored list is the entire truth: a
// starter article the admin deleted stays deleted.
const _kbArticles = (cfg) => {
  const saved = _normKbArticles(cfg && cfg.articles);
  if (cfg && cfg.seeded) return saved;
  return [..._normKbArticles(DEFAULT_KB_ARTICLES), ...saved];
};

// Public: every article — the client shows exactly this list.
const knowledgeBase = asyncHandler(async (req, res) => {
  const cfg = await systemSettings.getSetting('kb.config');
  res.set('Cache-Control', PUBLIC_CACHE);
  sendSuccess(res, { articles: _kbArticles(cfg) });
});

// Admin: the same list, starter articles included, so they can be edited.
const getKnowledgeConfig = asyncHandler(async (req, res) => {
  const cfg = await systemSettings.getSetting('kb.config');
  sendSuccess(res, { articles: _kbArticles(cfg) });
});

// Admin: replace the knowledge base ({ articles }) — the whole list.
const setKnowledgeConfig = asyncHandler(async (req, res) => {
  const b = req.body || {};
  const next = { articles: _normKbArticles(b.articles).slice(0, 100), seeded: true };
  await systemSettings.setSetting('kb.config', next, req.userId);
  await audit(req, 'CMS_KNOWLEDGE_BASE_UPDATE', null, { count: next.articles.length });
  sendSuccess(res, { articles: next.articles });
});

// ── App download (the landing page's "Trade Anytime, Anywhere" section) ──
// Stored in systemSettings under 'app.download.config' as { links, activeIds }.
// The admin keeps several APK links (one per release, a mirror, one per app, …)
// and ticks the ones the landing page shows — any number, in the list's order;
// none ticked shows none. Settings saved before the page could show several
// hold a single `activeId`, read as a list of one. The public read returns
// only the ticked links, each with its QR code drawn here — the browser needs
// no QR library and the link is sent to no third-party QR service.
const DOWNLOAD_KEY = 'app.download.config';
const MAX_DOWNLOAD_LINKS = 20;

// https only: browsers block an http download started from an https page.
const _isHttpsUrl = (s) => {
  try { return new URL(String(s)).protocol === 'https:'; } catch (_) { return false; }
};

const _normDownloadLinks = (arr) => {
  const seen = new Set();
  return (Array.isArray(arr) ? arr : []).map((l) => {
    let id = String((l && l.id) || '').slice(0, 64);
    if (!id || seen.has(id)) id = `dl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    seen.add(id);
    return {
      id,
      label:   String((l && l.label) || '').trim().slice(0, 80),
      url:     String((l && l.url) || '').trim().slice(0, 2048),
      version: String((l && l.version) || '').trim().slice(0, 32),
    };
  });
};

// The ids asked to be shown — `activeIds`, or the single `activeId` of a
// setting (or an admin page) from before several could be shown.
const _askedIds = (cfg) => {
  if (!cfg) return [];
  if (Array.isArray(cfg.activeIds)) return cfg.activeIds.map(String);
  return cfg.activeId != null ? [String(cfg.activeId)] : [];
};

// Only ids that name a link, once each, in the links' order.
const _shownIds = (links, asked) => {
  const want = new Set(asked);
  return links.filter((l) => want.has(l.id)).map((l) => l.id);
};

// What is stored, re-checked on the way out: a link that is not a valid
// https URL is never served, and an id that names no link shows nothing.
const _downloadConfig = (cfg) => {
  const links = _normDownloadLinks(cfg && cfg.links).filter((l) => l.label && _isHttpsUrl(l.url));
  return { links, activeIds: _shownIds(links, _askedIds(cfg)) };
};

const _qrCache = new Map();
const _qrFor = async (url) => {
  if (!_qrCache.has(url)) {
    if (_qrCache.size >= MAX_DOWNLOAD_LINKS) _qrCache.clear();
    _qrCache.set(url, await QRCode.toDataURL(url, {
      errorCorrectionLevel: 'M', margin: 1, width: 280, color: { dark: '#0F172A', light: '#FFFFFF' },
    }));
  }
  return _qrCache.get(url);
};

// Public: the links the landing page shows, each with its QR — or null.
// `links` holds every one; the first is also at the top level, the shape the
// page read when it could show only one.
const appDownload = asyncHandler(async (req, res) => {
  // A broker without a mobile app (Tenant.features.mobileApp off) offers none.
  if (!(await require('../services/tenantService').featureOnHere('mobileApp'))) {
    res.set('Cache-Control', PUBLIC_CACHE);
    return sendSuccess(res, null);
  }
  const { links, activeIds } = _downloadConfig(await systemSettings.getSetting(DOWNLOAD_KEY));
  const shown = links.filter((l) => activeIds.includes(l.id));
  res.set('Cache-Control', PUBLIC_CACHE);
  if (!shown.length) return sendSuccess(res, null);
  // The names are the admin's own; they go out only when the page has to tell
  // two or more apart.
  const named = shown.length > 1;
  const out = await Promise.all(shown.map(async (l) => ({
    url: l.url, version: l.version, ...(named ? { label: l.label } : {}), qr: await _qrFor(l.url),
  })));
  const { url, version, qr } = out[0];
  sendSuccess(res, { url, version, qr, links: out });
});

/**
 * The download links this site shows ([{ label, url, version }]), or [] when
 * none are set or the broker has no mobile app — for the site's landing page
 * (routes/sitePages). Same rules as appDownload above.
 */
const shownDownloadLinks = async () => {
  if (!(await require('../services/tenantService').featureOnHere('mobileApp'))) return [];
  const { links, activeIds } = _downloadConfig(await systemSettings.getSetting(DOWNLOAD_KEY));
  return links.filter((l) => activeIds.includes(l.id)).map(({ label, url, version }) => ({ label, url, version }));
};

// Admin: every link, and which are shown.
const getAppDownloadConfig = asyncHandler(async (req, res) => {
  sendSuccess(res, _downloadConfig(await systemSettings.getSetting(DOWNLOAD_KEY)));
});

// Admin: replace the list ({ links, activeIds }; a single activeId is still
// taken). Refused, not silently trimmed, so the admin never saves a link that
// then does not appear.
const setAppDownloadConfig = asyncHandler(async (req, res) => {
  const b = req.body || {};
  const links = _normDownloadLinks(b.links);
  if (links.length > MAX_DOWNLOAD_LINKS) {
    throw new AppError(`At most ${MAX_DOWNLOAD_LINKS} download links.`, 400, 'VALIDATION_ERROR');
  }
  const unnamed = links.find((l) => !l.label);
  if (unnamed) throw new AppError('Every download link needs a name.', 400, 'VALIDATION_ERROR');
  const badUrl = links.find((l) => !_isHttpsUrl(l.url));
  if (badUrl) {
    throw new AppError(`"${badUrl.label}": the link must be a full https:// URL.`, 400, 'VALIDATION_ERROR');
  }
  const activeIds = _shownIds(links, _askedIds(b));
  const next = { links, activeIds };
  await systemSettings.setSetting(DOWNLOAD_KEY, next, req.userId);
  await audit(req, 'CMS_APP_DOWNLOAD_UPDATE', null, { count: links.length, activeIds });
  sendSuccess(res, next);
});

// ── Service times (what the clients promise about turnaround) ──
// Stored in systemSettings under 'service.times'. The Helpdesk's "average
// first response", the deposit-proof review and the manual withdrawal
// processing time used to be written into each page of the web and the app;
// they are now the admin's. A blank field means the default below, so a
// settings document that predates this changes nothing.
const SERVICE_TIMES_KEY = 'service.times';
const SERVICE_TIMES_DEFAULTS = Object.freeze({
  supportReply: '2–4 hours',
  depositReview: '1–24 hours',
  withdrawalProcessing: '1–24 hours',
});
const SERVICE_TIME_MAX = 40;

// Every field present, trimmed; blank or missing → the default.
const _serviceTimes = (cfg) => {
  const out = {};
  for (const [k, def] of Object.entries(SERVICE_TIMES_DEFAULTS)) {
    const v = cfg && typeof cfg[k] === 'string' ? cfg[k].trim().slice(0, SERVICE_TIME_MAX) : '';
    out[k] = v || def;
  }
  return out;
};

// Public: the three times, as the pages print them.
const serviceTimes = asyncHandler(async (req, res) => {
  res.set('Cache-Control', PUBLIC_CACHE);
  sendSuccess(res, _serviceTimes(await systemSettings.getSetting(SERVICE_TIMES_KEY)));
});

// Admin: what is in force, and the defaults a blank field falls back to.
const getServiceTimesConfig = asyncHandler(async (req, res) => {
  const stored = (await systemSettings.getSetting(SERVICE_TIMES_KEY)) || {};
  sendSuccess(res, { values: _serviceTimes(stored), stored, defaults: SERVICE_TIMES_DEFAULTS });
});

// Admin: set any of the three. Too long is refused, not cut, so what the
// admin typed is what the pages show.
const setServiceTimesConfig = asyncHandler(async (req, res) => {
  const b = req.body || {};
  const next = {};
  for (const k of Object.keys(SERVICE_TIMES_DEFAULTS)) {
    const v = b[k] === undefined || b[k] === null ? '' : String(b[k]).trim();
    if (v.length > SERVICE_TIME_MAX) {
      throw new AppError(`Keep each time to ${SERVICE_TIME_MAX} characters.`, 400, 'VALIDATION_ERROR');
    }
    next[k] = v;
  }
  await systemSettings.setSetting(SERVICE_TIMES_KEY, next, req.userId);
  await audit(req, 'CMS_SERVICE_TIMES_UPDATE', null, next);
  sendSuccess(res, { values: _serviceTimes(next), stored: next, defaults: SERVICE_TIMES_DEFAULTS });
});

// Single published page by slug. Honors visibility; tracks views.
const getPublicBySlug = asyncHandler(async (req, res) => {
  const page = await CmsPage.findOne({ slug: String(req.params.slug).toLowerCase(), status: 'PUBLISHED' }).lean();
  if (!page) throw new AppError('Page not found', 404, 'NOT_FOUND');
  if (page.visibility === 'AUTH' && !req.user) {
    throw new AppError('Please sign in to view this page', 401, 'AUTH_REQUIRED');
  }
  // Fire-and-forget view counter (don't block the response).
  CmsPage.updateOne({ _id: page._id }, { $inc: { views: 1 } }).catch(() => {});
  res.set('Cache-Control', page.visibility === 'AUTH' ? 'private, max-age=30' : PUBLIC_CACHE);
  sendSuccess(res, page);
});

/* ───────────────────────── ADMIN ───────────────────────── */

const adminList = asyncHandler(async (req, res) => {
  const filter = {};
  if (req.query.status) filter.status = String(req.query.status).toUpperCase();
  if (req.query.q) {
    const rx = new RegExp(String(req.query.q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ title: rx }, { slug: rx }];
  }
  const pages = await CmsPage.find(filter).sort({ order: 1, createdAt: -1 }).lean();
  sendSuccess(res, pages);
});

const adminGet = asyncHandler(async (req, res) => {
  const page = await CmsPage.findById(req.params.id).lean();
  if (!page) throw new AppError('Page not found', 404);
  sendSuccess(res, page);
});

const adminCreate = asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (!b.title) throw new AppError('Title is required', 400);
  const slug = await uniqueSlug(CmsPage, b.slug || b.title);
  const maxOrder = await CmsPage.findOne().sort({ order: -1 }).select('order').lean();
  const page = await CmsPage.create({
    title: b.title,
    slug,
    content: sanitizeHtml(b.content),
    status: b.status === 'PUBLISHED' ? 'PUBLISHED' : 'DRAFT',
    visibility: b.visibility === 'AUTH' ? 'AUTH' : 'PUBLIC',
    featuredImageUrl: b.featuredImageUrl || '',
    seoTitle: b.seoTitle || '',
    seoDescription: b.seoDescription || '',
    metaKeywords: normalizeKeywords(b.metaKeywords),
    showInFooter: b.showInFooter !== false,
    footerLabel: b.footerLabel || '',
    footerColumn: b.footerColumn || 'Company',
    openInNewTab: !!b.openInNewTab,
    order: Number.isFinite(+b.order) ? +b.order : ((maxOrder?.order || 0) + 1),
    language: b.language || 'en',
    publishedAt: b.status === 'PUBLISHED' ? new Date() : null,
    createdBy: req.userId,
  });
  await audit(req, 'CMS_PAGE_CREATE', page._id, { slug: page.slug, status: page.status });
  sendSuccess(res, page, 201);
});

const adminUpdate = asyncHandler(async (req, res) => {
  const page = await CmsPage.findById(req.params.id);
  if (!page) throw new AppError('Page not found', 404);
  const b = req.body || {};

  if (b.title !== undefined) page.title = b.title;
  if (b.slug !== undefined && b.slug) page.slug = await uniqueSlug(CmsPage, b.slug, page._id);
  if (b.content !== undefined) page.content = sanitizeHtml(b.content);
  if (b.visibility !== undefined) page.visibility = b.visibility === 'AUTH' ? 'AUTH' : 'PUBLIC';
  if (b.featuredImageUrl !== undefined) page.featuredImageUrl = b.featuredImageUrl || '';
  if (b.seoTitle !== undefined) page.seoTitle = b.seoTitle || '';
  if (b.seoDescription !== undefined) page.seoDescription = b.seoDescription || '';
  if (b.metaKeywords !== undefined) page.metaKeywords = normalizeKeywords(b.metaKeywords);
  if (b.showInFooter !== undefined) page.showInFooter = !!b.showInFooter;
  if (b.footerLabel !== undefined) page.footerLabel = b.footerLabel || '';
  if (b.footerColumn !== undefined) page.footerColumn = b.footerColumn || 'Company';
  if (b.openInNewTab !== undefined) page.openInNewTab = !!b.openInNewTab;
  if (b.order !== undefined && Number.isFinite(+b.order)) page.order = +b.order;
  if (b.language !== undefined) page.language = b.language || 'en';
  if (b.status !== undefined) {
    const next = b.status === 'PUBLISHED' ? 'PUBLISHED' : 'DRAFT';
    if (next === 'PUBLISHED' && page.status !== 'PUBLISHED') page.publishedAt = new Date();
    page.status = next;
  }
  page.updatedBy = req.userId;
  await page.save();
  await audit(req, 'CMS_PAGE_UPDATE', page._id, { slug: page.slug, status: page.status });
  sendSuccess(res, page);
});

const adminPublish = asyncHandler(async (req, res) => {
  const publish = req.body.publish !== false;
  const page = await CmsPage.findById(req.params.id);
  if (!page) throw new AppError('Page not found', 404);
  page.status = publish ? 'PUBLISHED' : 'DRAFT';
  if (publish && !page.publishedAt) page.publishedAt = new Date();
  page.updatedBy = req.userId;
  await page.save();
  await audit(req, publish ? 'CMS_PAGE_PUBLISH' : 'CMS_PAGE_UNPUBLISH', page._id, { slug: page.slug });
  sendSuccess(res, { _id: page._id, status: page.status });
});

// Drag & drop reorder — accepts [{ id, order }, ...].
const adminReorder = asyncHandler(async (req, res) => {
  const orders = Array.isArray(req.body.orders) ? req.body.orders : [];
  if (!orders.length) throw new AppError('orders[] required', 400);
  await Promise.all(orders.map((o) =>
    CmsPage.updateOne({ _id: o.id }, { $set: { order: Number(o.order) || 0 } })
  ));
  await audit(req, 'CMS_PAGE_REORDER', null, { count: orders.length });
  sendSuccess(res, { ok: true });
});

const adminDelete = asyncHandler(async (req, res) => {
  const page = await CmsPage.findByIdAndDelete(req.params.id);
  if (!page) throw new AppError('Page not found', 404);
  await audit(req, 'CMS_PAGE_DELETE', page._id, { slug: page.slug });
  sendSuccess(res, { ok: true });
});

function normalizeKeywords(v) {
  if (Array.isArray(v)) return v.map((s) => String(s).trim()).filter(Boolean);
  if (typeof v === 'string') return v.split(',').map((s) => s.trim()).filter(Boolean);
  return [];
}

module.exports = {
  footerLinks, getPublicBySlug,
  adminList, adminGet, adminCreate, adminUpdate, adminPublish, adminReorder, adminDelete,
  getFooterConfig, setFooterConfig,
  economicCalendar, getEconomicConfig, setEconomicConfig,
  knowledgeBase, getKnowledgeConfig, setKnowledgeConfig,
  appDownload, getAppDownloadConfig, setAppDownloadConfig, shownDownloadLinks,
  serviceTimes, getServiceTimesConfig, setServiceTimesConfig,
  SERVICE_TIMES_DEFAULTS,
};
