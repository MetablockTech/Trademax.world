import type { FundsView, MoreStackParamList } from '@/navigation/types';

/**
 * Link paths → this app's screens.
 *
 * Admin-written content and server notifications link by path — a help
 * article says "/wallet", an announcement links "/plans", a news body links
 * "/news/some-slug". Each one has a screen here; this is the one table that
 * says which, so a help article, an announcement and a news article cannot
 * disagree about where "/reports" goes.
 *
 * A path with no screen here returns null, and the caller decides: the
 * Helpdesk hides its "Go to" button, HtmlContent opens the link outside the
 * app. Copy Trading (/copy-trading) and the Partner / IB room (/partner,
 * /affiliate, /ib-room) are switched off on the server, so their paths have
 * no screen and return null too.
 *
 * `webRoutes.test.ts` checks every path the server and the admin console
 * link to has a screen here.
 */

type MoreTarget = {
  [K in keyof MoreStackParamList]: undefined extends MoreStackParamList[K]
    ? { kind: 'more'; screen: K; params?: MoreStackParamList[K] }
    : { kind: 'more'; screen: K; params: MoreStackParamList[K] };
}[keyof MoreStackParamList];

export type WebDestination =
  | { kind: 'tab'; tab: 'Trade' | 'Quotes' | 'History' }
  | MoreTarget
  /** /stock/:symbol — the Quotes tab's instrument page. */
  | { kind: 'instrument'; symbol: string };

const more = <K extends keyof MoreStackParamList>(
  screen: K,
  params?: MoreStackParamList[K],
): WebDestination => (params === undefined ? { kind: 'more', screen } : { kind: 'more', screen, params }) as WebDestination;

const tab = (t: 'Trade' | 'Quotes' | 'History'): WebDestination => ({ kind: 'tab', tab: t });

/** Exact paths. Lower-case, no trailing slash. */
const EXACT: Record<string, WebDestination> = {
  '/dashboard': tab('Trade'),
  '/trade': tab('Trade'),
  '/markets': tab('Quotes'),
  '/explore': more('Markets'),
  '/explore/india': more('Markets'),
  '/explore/crypto': more('Markets'),
  '/fno': more('Fno'),
  '/options': more('OptionChain'),
  '/watchlist': more('Watchlist'),
  '/wishlist': more('Watchlist'),
  '/favorites': more('Watchlist'),
  '/broker': more('Brokers'),
  '/orders': more('Orders'),
  '/reports': more('Reports'),
  '/alerts': more('Alerts'),
  '/signals': more('Signals'),
  '/plans': more('Plans'),
  '/bonuses': more('Plans'),
  '/wallet': more('Funds'),
  '/funds': more('Funds'),
  '/accounts': more('Funds'),
  '/accounts/new': more('Funds', { view: 'details' }),
  '/subscription-wallet': more('Funds', { view: 'subscription' }),
  '/bonus-wallet': more('Funds', { view: 'bonus' }),
  '/profile': more('Profile'),
  '/helpdesk': more('Helpdesk'),
  '/helpdesk/chat': more('Helpdesk'),
  '/feedback': more('Feedback'),
  '/news': more('News'),
};

/** The Wallet page's `?action=` deep link (Wallet.jsx). */
const WALLET_ACTION: Record<string, FundsView> = {
  deposit: 'grow',
  withdraw: 'withdraw',
  transfer: 'transfer',
};

const segment = (raw: string | undefined): string | null => {
  if (!raw) return null;
  try {
    const s = decodeURIComponent(raw).trim();
    return s ? s : null;
  } catch {
    return null;
  }
};

/**
 * Where a web path opens in this app, or null.
 *
 * Takes a path ("/plans"), a path with a query or hash, or an app-scheme
 * link ("forexmt5://plans"). Absolute web URLs are classified before they
 * get here (utils/htmlParse classifyLink strips the web origin).
 */
export const webDestination = (link: string | null | undefined): WebDestination | null => {
  if (!link) return null;
  let raw = link.trim();
  // forexmt5://plans → /plans
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.exec(raw);
  if (scheme) {
    if (/^https?:/i.test(raw)) return null;
    raw = `/${raw.slice(scheme[0].length)}`;
  }
  if (!raw.startsWith('/')) return null;

  const [pathPart = '', queryPart = ''] = raw.split('#')[0]!.split('?');
  const path = pathPart.replace(/\/+$/, '') || '/';
  const lower = path.toLowerCase();

  if (lower === '/wallet') {
    const action = new RegExp('(?:^|&)action=([^&]+)').exec(queryPart)?.[1]?.toLowerCase();
    const view = action ? WALLET_ACTION[action] : undefined;
    if (view) return more('Funds', { view });
  }
  if (lower === '/options') {
    const underlying = segment(new RegExp('(?:^|&)(?:symbol|underlying)=([^&]+)', 'i').exec(queryPart)?.[1]);
    if (underlying) return more('OptionChain', { underlying: underlying.toUpperCase() });
  }

  const exact = EXACT[lower];
  if (exact) return exact;

  const parts = path.split('/').filter(Boolean);
  const [head, second] = parts;
  const key = head?.toLowerCase();
  if (parts.length === 2 && key === 'news') {
    const slug = segment(second);
    if (slug) return more('NewsArticle', { slug: slug.toLowerCase() });
  }
  if (parts.length === 2 && key === 'page') {
    const slug = segment(second);
    if (slug) return more('CmsPage', { slug: slug.toLowerCase() });
  }
  // /accounts/new/:tierCode — the web's configure step for one tier; here
  // the New trading account panel lives in Funds → Account details.
  if (parts.length === 3 && key === 'accounts' && second?.toLowerCase() === 'new') {
    return more('Funds', { view: 'details' });
  }
  if (parts.length === 2 && key === 'stock') {
    const symbol = segment(second);
    if (symbol) return { kind: 'instrument', symbol: symbol.toUpperCase() };
  }
  return null;
};
