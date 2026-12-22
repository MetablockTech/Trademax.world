/**
 * The client spec's Terms & Conditions, shipped as a CMS page.
 *
 * Until now the text existed only if an admin typed it into Admin → CMS Pages.
 * ensureTermsPage() creates it once — PUBLISHED, in the footer under "Legal",
 * which is what puts it in the app's Legal & info list (cmsPageController.
 * footerLinks: status PUBLISHED + showInFooter + language 'en') and on the
 * web footer. It never overwrites: if the platform already has a page with
 * one of these slugs, or titled "Terms & Conditions" / "Terms and Conditions",
 * nothing is written — an admin's edits always win. Called by seed.js and
 * seedProd.js; safe to run any number of times.
 *
 * Neutral wording on purpose ("the Company", "the server", "our Support
 * Team"): the page belongs to whichever brand runs the platform.
 */
const SLUG = 'terms-conditions';
// Slugs an admin-made T&C page would plausibly have ("Terms & Conditions"
// slugifies to terms-conditions in the admin's editor).
const KNOWN_SLUGS = [SLUG, 'terms-and-conditions', 'terms', 'terms-of-service', 'tnc'];
const TITLE_RE = /^\s*terms\s*(&|&amp;|and)\s*conditions\s*$/i;

const TITLE = 'Terms & Conditions';

const CONTENT = `
<p>Please read these Terms &amp; Conditions carefully. By trading on this platform you agree to be bound by them.</p>

<h2>1. Prohibited Trading Activities</h2>
<p>The following trading activities are strictly prohibited on our platform:</p>
<ul>
  <li>STBT &amp; BTST</li>
  <li>Jobbing</li>
  <li>Short-Term Trading</li>
  <li>Hedging</li>
  <li>Line Trading</li>
  <li>Fatka</li>
  <li>Chamka</li>
  <li>Chakri</li>
  <li>Any fraudulent or manipulative trading activity</li>
</ul>
<p>If any suspicious or prohibited trading activity is detected, all related profits may be reversed and the applicable brokerage charges will also be deducted.</p>
<p><strong>Note:</strong> Such trades may be reversed with or without prior notice.</p>
<p>हमारे प्लेटफॉर्म पर STBT, BTST, जॉबिंग, शॉर्ट-टर्म ट्रेडिंग, हेजिंग, लाइन, फटका, चमका, चकरी तथा किसी भी प्रकार की संदिग्ध या धोखाधड़ी वाली ट्रेडिंग पूरी तरह प्रतिबंधित है। यदि किसी खाते में इस प्रकार का लाभ पाया जाता है, तो संबंधित ट्रेड का लाभ रिवर्स कर दिया जाएगा तथा ब्रोकरेज भी लागू होगी। नोट: ऐसे ट्रेड किसी भी समय, सूचना के साथ या बिना सूचना के, रिवर्स किए जा सकते हैं।</p>

<h2>2. Same Device / Same IP</h2>
<p>If trading activity is detected from the same IP address or the same device across multiple accounts, such trades may be removed automatically.</p>

<h2>3. Margin Shortfall</h2>
<p>If your position is squared off by the server due to insufficient margin, it will not be reopened. Please maintain adequate carry-forward margin at all times.</p>

<h2>4. Long-Term Holding</h2>
<p>Holding positions for more than 2 weeks is not permitted.</p>

<h2>5. Minimum Trading Requirement</h2>
<p>A minimum of 10 trades per week is required to keep your account active.</p>

<h2>6. Corporate Actions</h2>
<p>In the event of a Dividend, Bonus, Merger, Demerger or Lot Size Change, all open positions in the affected script may be squared off before the Ex-Date at the prevailing Bid/Ask price.</p>

<h2>7. Server Issues</h2>
<p>If the server is unavailable or a technical issue occurs, trades may be accepted through Call or Message at the current market price, provided your Login ID and Name are shared correctly.</p>

<h2>8. Auto Square-Off</h2>
<p>If your remaining available margin falls below 10% of the margin used, the server may automatically square off your positions. Such positions will not be reopened.</p>

<h2>9. Advance Stop Loss</h2>
<p>Advance Stop Loss orders are not permitted on the server.</p>

<h2>10. Rejected SL / BID</h2>
<p>If your SL or BID is rejected or cancelled due to insufficient margin, it will not be reinstated.</p>

<h2>11. Incorrect High/Low Execution</h2>
<p>If an SL or BID is executed incorrectly due to an abnormal High/Low price, claims will only be considered within 15 minutes of the High/Low occurrence, or before market closing, whichever is earlier.</p>

<h2>12. Account Security</h2>
<p>After receiving your account credentials, change your password immediately. Never share your Login ID or Password with anyone. Claims such as “The trade was not placed by me or from my device.” will not be accepted.</p>

<h2>13. SGX / COMEX / FOREX</h2>
<p>All High, Low, BID and SL executions will be processed strictly according to the server's Buyer/Seller prices. Rates from any other platform or application will not be considered.</p>

<h2>14. Dispute Resolution</h2>
<p>In the event of any dispute, the Company's decision shall be final and binding.</p>

<h2>Need Assistance?</h2>
<p>For technical support, account-related queries, or trading assistance, please contact your Manager or our Support Team.</p>
`.trim();

/** The page as it is created (an admin can change every field afterwards). */
const PAGE = Object.freeze({
  title: TITLE,
  slug: SLUG,
  content: CONTENT,
  status: 'PUBLISHED',
  visibility: 'PUBLIC',
  showInFooter: true,
  footerLabel: '',
  footerColumn: 'Legal',
  openInNewTab: false,
  order: 0,
  language: 'en',
  seoTitle: TITLE,
  seoDescription: 'Trading terms: prohibited activities, margin and square-off rules, holding limits, corporate actions and account security.',
});

/**
 * Create a site's Terms & Conditions page unless it already has one.
 * Without `tenantId` it is the platform's own site (its tenant, or rows from
 * before tenancy); with one, that broker's site — CMS pages are per broker,
 * so a white-label app only shows its own broker's pages.
 * @returns {Promise<{ created: boolean, slug: string }>}
 */
async function ensureTermsPage({ log = console.log, tenantId = null } = {}) {
  const CmsPage = require('../models/CmsPage');
  let scope;
  if (tenantId) {
    scope = { tenantId };
  } else {
    let platformId = null;
    try {
      const def = await require('../services/tenantService').defaultTenant();
      platformId = def ? def.id : null;
    } catch (_) { /* no tenants yet — every page is the platform's */ }
    // The platform's pages: its own tenant, or rows written before tenancy.
    scope = platformId ? { $or: [{ tenantId: platformId }, { tenantId: null }] } : {};
  }
  const existing = await CmsPage.findOne({
    $and: [scope, { $or: [{ slug: { $in: KNOWN_SLUGS } }, { title: TITLE_RE }] }],
  }).setOptions({ tenant: false }).select('_id slug').lean();
  if (existing) {
    log(`• Terms & Conditions page already exists (/${existing.slug}) — left as it is`);
    return { created: false, slug: existing.slug };
  }

  try {
    await CmsPage.create({ ...PAGE, publishedAt: new Date(), ...(tenantId ? { tenantId } : {}) });
  } catch (e) {
    if (e && e.code === 11000) { // created by a concurrent run
      log('• Terms & Conditions page already exists — left as it is');
      return { created: false, slug: SLUG };
    }
    throw e;
  }
  log(`✓ Terms & Conditions page created (/${SLUG}, Legal & info)`);
  return { created: true, slug: SLUG };
}

/**
 * The same for every white-label broker (seed scripts). Creates the page only
 * where a broker has none; an edited page is never overwritten.
 */
async function ensureTermsPagesForBrokers({ log = console.log } = {}) {
  const Tenant = require('../models/Tenant');
  const brokers = await Tenant.find({ isDefault: { $ne: true } }).select('_id code').lean();
  let created = 0;
  for (const b of brokers) {
    const r = await ensureTermsPage({ tenantId: b._id, log: () => {} });
    if (r.created) created += 1;
  }
  if (brokers.length) log(`✓ Terms & Conditions: ${created} broker site(s) given the page, ${brokers.length - created} already had one`);
  return { brokers: brokers.length, created };
}

module.exports = { ensureTermsPage, ensureTermsPagesForBrokers, PAGE, SLUG, KNOWN_SLUGS };
