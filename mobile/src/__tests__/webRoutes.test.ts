import fs from 'fs';
import path from 'path';

import { classifyLink } from '@/utils/htmlParse';
import { webDestination } from '@/utils/webRoutes';

/**
 * Link paths → this app's screens (utils/webRoutes).
 *
 * The server writes paths into what it sends — a notification's link, a help
 * article's "Go to", the footer's page links, a price alert's trade link — and
 * the admin console suggests one for announcements and articles. Each must
 * open a screen here. The paths are read from backend/src and admin/src, so a
 * new one fails this test until someone decides where it goes.
 *
 * The sign-in paths the server emails (verify-email, reset-password) are not
 * screens of this table: the navigator's sign-in links take them.
 */

const ROOT = path.join(__dirname, '../../..');
const read = (p: string): string => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

const jsUnder = (dir: string): string[] =>
  fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : jsUnder(rel);
    return /\.js$/.test(e.name) ? [rel] : [];
  });

/** Every path the server puts in a `link` or `href`; a `${…}` tail is cut off. */
const SERVER_PATHS = [
  ...new Set(jsUnder('backend/src').flatMap((f) => [...read(f).matchAll(/\b(?:link|href)\s*[:=]\s*['`](\/[^'`$]*)/g)].map((m) => m[1]!))),
].sort();

/** The path the admin console suggests in each link field. */
const ADMIN_SUGGESTED = ['admin/src/pages/GlobalAlerts.jsx', 'admin/src/pages/KnowledgeBase.jsx'].flatMap((f) =>
  [...read(f).matchAll(/'link'[^>]*placeholder="(\/[^"]*)"/g)].map((m) => m[1]!),
);

/** The navigator's sign-in links (RootNavigator LINKING). */
const NAV = read('mobile/src/navigation/RootNavigator.tsx');
const SIGN_IN_LINKS = Object.values(
  Object.fromEntries([...(/config: \{\s*screens: \{([^}]+)\}/.exec(NAV)?.[1] ?? '').matchAll(/(\w+): '([^']+)'/g)].map((m) => [m[1]!, m[2]!])),
);

/** A `${…}` that was cut off leaves a trailing slash: give it a slug. */
const sample = (p: string): string => (p.endsWith('/') ? `${p}terms` : p);

describe('link paths → screens', () => {
  it('reads the paths the server and the admin console link to', () => {
    expect(SERVER_PATHS).toEqual(expect.arrayContaining(['/orders', '/wallet', '/trade', '/profile', '/page/', '/trade?symbol=']));
    // Copy Trading and the Partner / IB room are switched off on the server,
    // which no longer links to either.
    expect(SERVER_PATHS.filter((p) => /^\/(ib-room|partner|affiliate|copy-trading)/.test(p))).toEqual([]);
    expect(ADMIN_SUGGESTED).toEqual(['/wallet', '/wallet']);
  });

  it.each(SERVER_PATHS)('%s (server) has a screen here', (p) => {
    expect(webDestination(sample(p))).not.toBeNull();
  });

  it.each([...new Set(ADMIN_SUGGESTED)])('%s (admin suggestion) has a screen here', (p) => {
    expect(webDestination(p)).not.toBeNull();
  });

  it("the emailed sign-in paths are the navigator's, not this table's", () => {
    const emailed = [...read('backend/src/services/emailService.js').matchAll(/\}\/([\w-]+)\?token=/g)].map((m) => m[1]!);
    expect(emailed.sort()).toEqual(['reset-password', 'verify-email']);
    for (const p of emailed) {
      expect(SIGN_IN_LINKS).toContain(p);
      expect(webDestination(`/${p}?token=abc`)).toBeNull();
    }
    for (const p of ['/login', '/register', '/forgot-password', '/download']) expect(webDestination(p)).toBeNull();
  });

  it('names the screen and carries the page parameter', () => {
    expect(webDestination('/news/RBI-Holds-Rates')).toEqual({ kind: 'more', screen: 'NewsArticle', params: { slug: 'rbi-holds-rates' } });
    expect(webDestination('/page/Terms')).toEqual({ kind: 'more', screen: 'CmsPage', params: { slug: 'terms' } });
    expect(webDestination('/stock/reliance')).toEqual({ kind: 'instrument', symbol: 'RELIANCE' });
    expect(webDestination('/dashboard')).toEqual({ kind: 'tab', tab: 'Trade' });
    expect(webDestination('/accounts/new/STANDARD')).toEqual({ kind: 'more', screen: 'Funds', params: { view: 'details' } });
  });

  it('Copy Trading and the Partner / IB room are gone: their old paths open nothing', () => {
    for (const p of ['/copy-trading', '/copy-trading/trader/abc', '/partner', '/affiliate', '/ib-room']) {
      expect(webDestination(p)).toBeNull();
    }
  });

  it("follows the Wallet's ?action= and the option chain's ?underlying=", () => {
    expect(webDestination('/wallet?action=deposit')).toEqual({ kind: 'more', screen: 'Funds', params: { view: 'grow' } });
    expect(webDestination('/wallet?action=withdraw')).toEqual({ kind: 'more', screen: 'Funds', params: { view: 'withdraw' } });
    expect(webDestination('/wallet?x=1')).toEqual({ kind: 'more', screen: 'Funds' });
    expect(webDestination('/options?underlying=banknifty')).toEqual({ kind: 'more', screen: 'OptionChain', params: { underlying: 'BANKNIFTY' } });
    expect(webDestination('/subscription-wallet')).toEqual({ kind: 'more', screen: 'Funds', params: { view: 'subscription' } });
  });

  it('takes trailing slashes, hashes, case and the app scheme; refuses other hosts', () => {
    expect(webDestination('/Plans/#top')).toEqual({ kind: 'more', screen: 'Plans' });
    expect(webDestination('forexmt5://reports')).toEqual({ kind: 'more', screen: 'Reports' });
    expect(webDestination('https://example.com/plans')).toBeNull();
    expect(webDestination('plans')).toBeNull();
    expect(webDestination(null)).toBeNull();
  });

  it("a full link to the platform's own site is an app link (HtmlContent passes the site origin)", () => {
    const t = classifyLink('https://trading.example.com/reports', { webOrigin: 'https://trading.example.com' });
    expect(t).toEqual({ kind: 'internal', path: '/reports' });
    expect(classifyLink('https://other.com/reports', { webOrigin: 'https://trading.example.com' }).kind).toBe('external');
  });
});
