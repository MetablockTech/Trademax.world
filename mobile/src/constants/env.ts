/**
 * Centralised, typed environment configuration.
 *
 * Every value is read once at module load. Nothing in the app reads
 * `process.env` directly — that keeps configuration auditable and makes
 * the "no hardcoded production URLs" rule enforceable by grep.
 *
 * Resolution order per key:
 *   1. EXPO_PUBLIC_* env var (inlined at build time)
 *   2. `expo.extra` in app.json (per-build profile)
 *   3. The development-safe fallback below
 */
import Constants from 'expo-constants';

type Extra = {
  apiBaseUrl?: string;
  wsUrl?: string;
  enableMockFeed?: boolean;
};

const extra = (Constants.expoConfig?.extra ?? {}) as Extra;

const str = (value: string | undefined, fallback: string): string =>
  value !== undefined && value !== '' ? value : fallback;

const num = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const bool = (value: string | undefined, fallback: boolean): boolean => {
  if (value === undefined || value === '') return fallback;
  return value === 'true' || value === '1';
};

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

const rawLogLevel = str(process.env.EXPO_PUBLIC_LOG_LEVEL, __DEV__ ? 'debug' : 'warn');
const LOG_LEVELS: readonly LogLevel[] = ['debug', 'info', 'warn', 'error', 'silent'];
const logLevel: LogLevel = (LOG_LEVELS as readonly string[]).includes(rawLogLevel)
  ? (rawLogLevel as LogLevel)
  : 'warn';

/**
 * Endpoint paths. `:symbol` / `:id` are substituted by the API layer.
 * Defaults match the platform backend this client ships against; any of
 * them can be repointed per environment without touching code.
 */
export const ENDPOINTS = {
  login: str(process.env.EXPO_PUBLIC_EP_LOGIN, '/api/auth/login'),
  refresh: str(process.env.EXPO_PUBLIC_EP_REFRESH, '/api/auth/refresh'),
  logout: str(process.env.EXPO_PUBLIC_EP_LOGOUT, '/api/auth/logout'),
  me: str(process.env.EXPO_PUBLIC_EP_ME, '/api/auth/me'),
  // Algorooms link: is it on for this site, and the signed landing URL.
  algoStatus: str(process.env.EXPO_PUBLIC_EP_ALGO_STATUS, '/api/algo/status'),
  algoSso: str(process.env.EXPO_PUBLIC_EP_ALGO_SSO, '/api/algo/sso'),
  // Sign-up, the emailed-code password reset (forgot → verify code → set),
  // the older reset-by-link confirm, and the email verification link.
  register: str(process.env.EXPO_PUBLIC_EP_REGISTER, '/api/auth/register'),
  forgotPassword: str(process.env.EXPO_PUBLIC_EP_FORGOT_PASSWORD, '/api/auth/forgot-password'),
  verifyResetOtp: str(process.env.EXPO_PUBLIC_EP_VERIFY_RESET_OTP, '/api/auth/verify-reset-otp'),
  resetPasswordOtp: str(process.env.EXPO_PUBLIC_EP_RESET_PASSWORD, '/api/auth/reset-password'),
  passwordResetConfirm: str(process.env.EXPO_PUBLIC_EP_PASSWORD_RESET_CONFIRM, '/api/auth/password-reset/confirm'),
  verifyEmail: str(process.env.EXPO_PUBLIC_EP_VERIFY_EMAIL, '/api/auth/verify-email'),
  // Profile → Security and Devices (the web's Profile.jsx tabs).
  changePassword: str(process.env.EXPO_PUBLIC_EP_CHANGE_PASSWORD, '/api/auth/change-password'),
  resendVerification: str(process.env.EXPO_PUBLIC_EP_RESEND_VERIFICATION, '/api/auth/resend-verification'),
  twoFactor: str(process.env.EXPO_PUBLIC_EP_TWO_FACTOR, '/api/auth/2fa'),
  devices: str(process.env.EXPO_PUBLIC_EP_DEVICES, '/api/auth/devices'),
  // Profile → KYC. Uploads move a NOT_SUBMITTED / REJECTED account to PENDING.
  kycDocuments: str(process.env.EXPO_PUBLIC_EP_KYC_DOCUMENTS, '/api/compliance/kyc/documents'),

  instruments: str(process.env.EXPO_PUBLIC_EP_INSTRUMENTS, '/api/instruments'),
  instrumentSearch: str(process.env.EXPO_PUBLIC_EP_INSTRUMENT_SEARCH, '/api/instruments/search'),
  // Markets (web Explore / F&O / option chain): the validated option chain,
  // the Indian headlines strip, and the economic calendar — the live feed
  // plus the admin's switch and events (Admin → Economic Calendar).
  optionChain: str(process.env.EXPO_PUBLIC_EP_OPTION_CHAIN, '/api/instruments/option-chain'),
  newsFeed: str(process.env.EXPO_PUBLIC_EP_NEWS_FEED, '/api/instruments/news-feed'),
  economicCalendarLive: str(process.env.EXPO_PUBLIC_EP_ECONOMIC_CALENDAR_LIVE, '/api/instruments/economic-calendar'),
  economicCalendarConfig: str(process.env.EXPO_PUBLIC_EP_ECONOMIC_CALENDAR, '/api/cms/economic-calendar'),
  watchlist: str(process.env.EXPO_PUBLIC_EP_WATCHLIST, '/api/instruments/watchlist'),
  candles: str(process.env.EXPO_PUBLIC_EP_CANDLES, '/api/instruments/:symbol/candles'),

  accounts: str(process.env.EXPO_PUBLIC_EP_ACCOUNTS, '/api/user/accounts'),
  // Account TIERS as the admin configured them — the human name, badge and
  // labels behind TradingAccount.accountType, which is only a code.
  accountPlans: str(process.env.EXPO_PUBLIC_EP_ACCOUNT_PLANS, '/api/account-plans'),
  profile: str(process.env.EXPO_PUBLIC_EP_PROFILE, '/api/user/profile'),

  // Price alerts live under /reports, not /alerts — /api/alerts is the
  // ADMIN global-announcement feed and answers a different shape entirely.
  alerts: str(process.env.EXPO_PUBLIC_EP_ALERTS, '/api/reports/alerts'),
  // The admin's announcements (routes/globalAlerts.js): pending + acknowledge.
  globalAlerts: str(process.env.EXPO_PUBLIC_EP_GLOBAL_ALERTS, '/api/alerts'),
  watchlists: str(process.env.EXPO_PUBLIC_EP_WATCHLISTS, '/api/watchlists'),

  // Subscription plans. /me carries the EFFECTIVE plan, which is what the
  // account can actually do today — not the one that was last paid for.
  plans: str(process.env.EXPO_PUBLIC_EP_PLANS, '/api/subscriptions/plans'),
  subscription: str(process.env.EXPO_PUBLIC_EP_SUBSCRIPTION, '/api/subscriptions/me'),
  chat: str(process.env.EXPO_PUBLIC_EP_CHAT, '/api/chat'),
  // Support tickets are the Feedback model's rows (userController
  // submitFeedback / listMyFeedback) — the web Helpdesk files them here too.
  feedback: str(process.env.EXPO_PUBLIC_EP_FEEDBACK, '/api/user/feedback'),
  // The Knowledge Base, as the admin keeps it (Admin → Knowledge Base). Public.
  knowledgeBase: str(process.env.EXPO_PUBLIC_EP_KNOWLEDGE_BASE, '/api/cms/knowledge-base'),
  // Admin → CMS: Daily News Updates (+ /categories, /:slug), the published
  // pages (/:slug) and the footer links that list them. All public.
  news: str(process.env.EXPO_PUBLIC_EP_NEWS, '/api/cms/news'),
  cmsPages: str(process.env.EXPO_PUBLIC_EP_CMS_PAGES, '/api/cms/pages'),
  footerLinks: str(process.env.EXPO_PUBLIC_EP_FOOTER_LINKS, '/api/cms/footer-links'),
  // Admin → Service Times: the support / deposit / withdrawal turnaround the pages promise.
  serviceTimes: str(process.env.EXPO_PUBLIC_EP_SERVICE_TIMES, '/api/cms/service-times'),
  // The Reports page's CSV downloads: /orders.csv, /positions.csv, /ledger.csv.
  reportsExport: str(process.env.EXPO_PUBLIC_EP_REPORTS_EXPORT, '/api/reports/export'),
  // /api/wallet is a mount point, not a resource — the wallet LIST lives at
  // /balances. Asking for the bare path 404s, and because the balance call
  // fans out to wallets + dashboard, that single 404 blanked Equity, Balance,
  // Used margin, Free margin and Margin level all at once.
  wallets: str(process.env.EXPO_PUBLIC_EP_WALLETS, '/api/wallet/balances'),
  dashboard: str(process.env.EXPO_PUBLIC_EP_DASHBOARD, '/api/user/dashboard'),

  // Funds. /api/wallet is a mount point — every resource below it is
  // addressed by its own path, the same lesson the bare-/api/wallet 404 taught.
  walletLedger: str(process.env.EXPO_PUBLIC_EP_WALLET_LEDGER, '/api/wallet/ledger'),
  walletDeposits: str(process.env.EXPO_PUBLIC_EP_WALLET_DEPOSITS, '/api/wallet/deposits'),
  walletDepositDetails: str(
    process.env.EXPO_PUBLIC_EP_WALLET_DEPOSIT_DETAILS,
    '/api/wallet/deposit-details',
  ),
  walletWithdrawals: str(process.env.EXPO_PUBLIC_EP_WALLET_WITHDRAWALS, '/api/wallet/withdrawals'),
  walletWithdrawalMethods: str(
    process.env.EXPO_PUBLIC_EP_WALLET_WITHDRAWAL_METHODS,
    '/api/wallet/withdrawal-methods',
  ),
  // The rest of the Funds hub: the Razorpay checkout pair, the in-account
  // converter, transfers between the trader's own accounts and to another
  // user.
  walletRazorpayOrder: str(process.env.EXPO_PUBLIC_EP_WALLET_RAZORPAY_ORDER, '/api/wallet/razorpay/order'),
  walletRazorpayVerify: str(process.env.EXPO_PUBLIC_EP_WALLET_RAZORPAY_VERIFY, '/api/wallet/razorpay/verify'),
  walletConvert: str(process.env.EXPO_PUBLIC_EP_WALLET_CONVERT, '/api/wallet/convert'),
  walletTransfers: str(process.env.EXPO_PUBLIC_EP_WALLET_TRANSFERS, '/api/wallet/transfers'),
  walletTransferUser: str(process.env.EXPO_PUBLIC_EP_WALLET_TRANSFER_USER, '/api/wallet/transfer-user'),
  walletTransferUserSettings: str(
    process.env.EXPO_PUBLIC_EP_WALLET_TRANSFER_USER_SETTINGS,
    '/api/wallet/transfer-user/settings',
  ),
  walletRecipients: str(process.env.EXPO_PUBLIC_EP_WALLET_RECIPIENTS, '/api/wallet/recipients/search'),

  // The two user-level wallets beside the trading accounts. "Main Wallet" is
  // the subscription wallet — the web renamed it, the API did not — and its
  // history is served from the subscriptions mount.
  mainWallet: str(process.env.EXPO_PUBLIC_EP_MAIN_WALLET, '/api/subscription-wallet'),
  mainWalletHistory: str(process.env.EXPO_PUBLIC_EP_MAIN_WALLET_HISTORY, '/api/subscriptions/history'),
  bonusWallet: str(process.env.EXPO_PUBLIC_EP_BONUS_WALLET, '/api/bonus-wallet'),

  // The Account Overview dashboard's figures, as the web reads them.
  lifetimeStats: str(process.env.EXPO_PUBLIC_EP_LIFETIME_STATS, '/api/user/dashboard/lifetime-stats'),
  monthlySeries: str(process.env.EXPO_PUBLIC_EP_MONTHLY_SERIES, '/api/user/dashboard/monthly-series'),

  orders:str(process.env.EXPO_PUBLIC_EP_ORDERS, '/api/trading/orders'),
  ordersOpen: str(process.env.EXPO_PUBLIC_EP_ORDERS_OPEN, '/api/trading/orders/open'),
  ordersHistory: str(process.env.EXPO_PUBLIC_EP_ORDERS_HISTORY, '/api/trading/orders/history'),

  positions: str(process.env.EXPO_PUBLIC_EP_POSITIONS, '/api/trading/positions'),
  positionsHistory: str(
    process.env.EXPO_PUBLIC_EP_POSITIONS_HISTORY,
    '/api/trading/positions/history',
  ),
  pushTokens: str(process.env.EXPO_PUBLIC_EP_PUSH_TOKENS, '/api/user/push-tokens'),

  // Broker connections — the MT4/MT5 (MetaApi), Indian-broker and crypto
  // exchange link-up. Every route under this mount sits behind a server-wide
  // module flag AND a per-client access gate, so a 404 here genuinely can
  // mean "the broker module is switched off" rather than "wrong URL".
  // brokerStore turns those refusals into sentences instead of letting them
  // read as an empty screen.
  brokers: str(process.env.EXPO_PUBLIC_EP_BROKERS, '/api/broker/brokers'),
  brokerConnections: str(
    process.env.EXPO_PUBLIC_EP_BROKER_CONNECTIONS,
    '/api/broker/connections',
  ),
  brokerFunds: str(process.env.EXPO_PUBLIC_EP_BROKER_FUNDS, '/api/broker/portfolio/funds'),
  // Broker quotes — used only to ask "does this broker list this symbol?"
  // before the order ticket lets an order be routed there. Same call the web
  // order form makes (brokerApi.quotes, mode LTP).
  brokerQuotes: str(process.env.EXPO_PUBLIC_EP_BROKER_QUOTES, '/api/broker/market/quotes'),
  // The Broker Terminal's own book — the web's Trade and Portfolio tabs.
  // Broker orders are a DIFFERENT mount from the platform's /api/trading:
  // they go to the trader's own broker account (routes/brokerOrders.js), are
  // keyed by OUR clientOrderId, and never touch the platform wallet.
  brokerOrders: str(process.env.EXPO_PUBLIC_EP_BROKER_ORDERS, '/api/orders'),
  brokerPortfolio: str(process.env.EXPO_PUBLIC_EP_BROKER_PORTFOLIO, '/api/broker/portfolio'),

  // A MANAGER's "My Users" (backend routes/hierarchy.js): their own clients,
  // opening a desk client (POST /clients) and a client's password reset
  // (POST /clients/:id/reset-password). All three sit behind the manager's
  // USER_MANAGEMENT permission (403 PERMISSION_DENIED when it is off) and the
  // server's hierarchy switch (404 when that is off).
  hierarchyUsers: str(process.env.EXPO_PUBLIC_EP_HIERARCHY_USERS, '/api/hierarchy/users'),
  hierarchyClients: str(process.env.EXPO_PUBLIC_EP_HIERARCHY_CLIENTS, '/api/hierarchy/clients'),
  // The app download link the admin publishes (Admin → CMS → App download),
  // which the welcome message hands a new client. Public.
  appDownload: str(process.env.EXPO_PUBLIC_EP_APP_DOWNLOAD, '/api/cms/app-download'),

  // Public (no auth) — the same rate the web client converts with.
  fxUsdInr: str(process.env.EXPO_PUBLIC_EP_FX_USDINR, '/api/fx/usdinr'),
} as const;

export type EndpointKey = keyof typeof ENDPOINTS;

/**
 * WebSocket URL derived from the API base.
 *
 * The two used to have INDEPENDENT defaults, so setting only the API base —
 * the obvious thing to do — left the socket pointed at the emulator alias
 * while REST went to production. Everything that loads over REST worked and
 * every live price silently never arrived, which reads as "the app is broken"
 * rather than "one variable is unset". Deriving means they cannot diverge
 * unless someone deliberately sets both.
 */
const deriveWsUrl = (apiBase: string): string => {
  const base = apiBase.replace(/\/+$/, '');
  if (/^https:/i.test(base)) return `${base.replace(/^https:/i, 'wss:')}/ws`;
  if (/^http:/i.test(base)) return `${base.replace(/^http:/i, 'ws:')}/ws`;
  return 'ws://10.0.2.2:5080/ws';
};

const apiBaseUrl = str(
  process.env.EXPO_PUBLIC_API_BASE_URL,
  extra.apiBaseUrl ?? 'http://10.0.2.2:5080',
);

export const ENV = {
  apiBaseUrl,
  /**
   * The web app's origin — where a link to a web page with no screen here is
   * opened, and the host of the admin's `/uploads/…` images. The API and
   * the web app share one host in this deployment; a split deployment sets
   * EXPO_PUBLIC_WEB_ORIGIN.
   */
  webOrigin: str(process.env.EXPO_PUBLIC_WEB_ORIGIN, apiBaseUrl.replace(/\/api\/?$/, '')).replace(/\/+$/, ''),
  wsUrl: str(process.env.EXPO_PUBLIC_WS_URL, extra.wsUrl ?? deriveWsUrl(apiBaseUrl)),
  apiTimeoutMs: num(process.env.EXPO_PUBLIC_API_TIMEOUT_MS, 15_000),

  /**
   * Mock feed is a DEVELOPMENT-ONLY affordance. The `__DEV__` guard means
   * a release build cannot serve synthetic prices even if the flag is set.
   */
  enableMockFeed: __DEV__ && bool(process.env.EXPO_PUBLIC_ENABLE_MOCK_FEED, extra.enableMockFeed ?? false),

  logLevel,
  isDev: __DEV__,

  wsMaxBackoffMs: num(process.env.EXPO_PUBLIC_WS_MAX_BACKOFF_MS, 30_000),
  wsBaseBackoffMs: 1_000,
  wsHeartbeatMs: 25_000,
  /** Silence beyond this window means the link is dead even if the socket says OPEN. */
  wsStaleAfterMs: 60_000,

  /** Ticks are coalesced and flushed to subscribers at most this often. */
  quoteFlushMs: num(process.env.EXPO_PUBLIC_QUOTE_FLUSH_MS, 100),
  /** A quote older than this is no longer presented as live (§14). */
  quoteStaleAfterMs: 15_000,
} as const;

if (ENV.isDev) {
  // Surfaces a misconfigured emulator host immediately instead of as a
  // stream of opaque network failures.
  // eslint-disable-next-line no-console
  console.log(`[env] api=${ENV.apiBaseUrl} ws=${ENV.wsUrl} mock=${ENV.enableMockFeed}`);
}
