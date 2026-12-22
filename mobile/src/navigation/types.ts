import type { NavigatorScreenParams } from '@react-navigation/native';

import type { OrderSide } from '@/constants/trading';
import type { TimeframeId } from '@/constants/timeframes';

/**
 * Navigation contract.
 *
 * Screens take a SYMBOL, never an instrument object. Passing the object
 * would freeze a snapshot of reference data into the navigation state;
 * taking the symbol means every screen reads the current record from the
 * store, and a precision or trading-status change is picked up everywhere.
 */
export type QuotesStackParamList = {
  QuotesList: undefined;
  InstrumentDetail: { symbol: string };
};

export type ChartsStackParamList = {
  ChartView: { symbol?: string; timeframe?: TimeframeId } | undefined;
};

export type TradeStackParamList = {
  TradeOverview: undefined;
};

export type HistoryStackParamList = {
  HistoryList: undefined;
};

/**
 * The Funds hub's views — the web Wallet's sidebar, item for item. Main
 * Wallet and Bonus Wallet are separate pages on the web; here they are views
 * of the same hub, so the nav stays in reach the way the web's sidebar does.
 */
export type FundsView =
  | 'details'
  | 'overview'
  | 'grow'
  | 'withdraw'
  | 'withdrawal-methods'
  | 'transfer'
  | 'subscription'
  | 'bonus'
  | 'history';

export type MoreStackParamList = {
  MoreMenu: undefined;
  Settings: undefined;
  AccountDetail: undefined;
  /**
   * The Broker Terminal: Trade, Portfolio and Accounts tabs. It lands on Trade
   * once an account can take orders, as the web terminal does.
   */
  Brokers: undefined;
  /**
   * The linked broker accounts alone — the drawer's "Manage accounts". The
   * same screen as the terminal's Accounts tab, without Trade and Portfolio:
   * those belong to the Broker Terminal only.
   */
  BrokerAccounts: undefined;
  /**
   * `broker` is the UPPERCASE registry code (e.g. 'DHAN', 'BINANCE'), and it
   * is REQUIRED, not an optional union: ConnectBrokerScreen reads
   * `route.params.broker` without a guard, and there is no sensible screen
   * to render without one — the form is built from that broker's
   * backend-declared credentialFields.
   */
  ConnectBroker: { broker: string };
  /** The brokers available to link — MetaTrader's "+" screen. */
  BrokerCatalogue: undefined;
  /**
   * The wallet hub — the web's Wallet page. `view` opens a view directly
   * (the web's `?action=deposit|withdraw|transfer` deep link); absent, it
   * lands on the Account Overview, as the web does.
   */
  Funds: { view?: FundsView } | undefined;
  Profile: undefined;
  /** Price alerts. */
  Alerts: undefined;
  /** Signals & Analysis: the desk's Buy / Sell calls and the technical reading. */
  Signals: undefined;
  /** Server-side named symbol lists. */
  Watchlist: undefined;
  /** Working and completed orders, with cancel. */
  Orders: undefined;
  /** Subscription tiers. */
  Plans: undefined;
  /** Support conversation. */
  Helpdesk: undefined;
  /** Daily News Updates — the admin's articles (web /news). */
  News: undefined;
  /** One article (web /news/:slug). */
  NewsArticle: { slug: string };
  /** The pages the admin lists in the web footer (terms, privacy…). */
  Legal: undefined;
  /** One admin page (web /page/:slug). `title` shows while it loads. */
  CmsPage: { slug: string; title?: string };
  /** Product feedback (web /feedback). */
  Feedback: undefined;
  /** Performance, closed trades and the CSV exports (web /reports). */
  Reports: undefined;
  /** Market overview — movers, sectors, indices (web /explore). */
  Markets: undefined;
  /** Futures & options home (web /fno). */
  Fno: undefined;
  /** Option chain for one underlying (web /options). */
  OptionChain: { underlying?: string } | undefined;
};

/**
 * The drawer holds exactly one route: the tabs.
 *
 * It is a MENU, not a second place to register screens. Every destination it
 * offers already lives in a tab or a stack, and listing them here as well
 * would give each screen two identities and two back behaviours.
 */
export type AppDrawerParamList = {
  Tabs: NavigatorScreenParams<MainTabParamList>;
};

export type MainTabParamList = {
  Quotes: NavigatorScreenParams<QuotesStackParamList>;
  Charts: NavigatorScreenParams<ChartsStackParamList>;
  Trade: NavigatorScreenParams<TradeStackParamList>;
  History: NavigatorScreenParams<HistoryStackParamList>;
  /**
   * Still a tab route, with no button on the bar: its screens (Funds,
   * Settings, Broker accounts…) are reached from the drawer, which addresses
   * them through this navigator.
   */
  More: NavigatorScreenParams<MoreStackParamList>;
};

export type RootStackParamList = {
  /** The drawer, which owns the tabs — see AppDrawerParamList. */
  Main: NavigatorScreenParams<AppDrawerParamList>;
  /**
   * The order ticket is a ROOT-level modal, reachable from Quotes, the
   * chart and the instrument detail alike, so the path to placing an
   * order is identical wherever the trader starts.
   */
  /**
   * A verification link opened while signed in — the same screen as signed
   * out, over the app, so tapping the email link never logs anyone out.
   */
  VerifyEmail: { token?: string } | undefined;
  OrderTicket: {
    symbol: string;
    side?: OrderSide;
    /** Pre-fills the limit price when opened from a chart level. */
    price?: string;
    /** Pre-fills the volume set on the chart's panel. */
    volume?: string;
  };
};

/**
 * The manager area — what a MANAGER gets instead of the trading terminal
 * (navigation/ManagerNavigator). The same shape as the trader's shell, scaled
 * down: a root stack (for the verification link) → a drawer → one stack.
 */
export type ManagerStackParamList = {
  /** The manager's own clients — the web admin's /my-users. */
  MyUsers: undefined;
  /** Open a client and hand over the welcome message. */
  NewClient: undefined;
  /**
   * A new password for one client. Only what identifies the client travels
   * here; the password itself is returned once and stays inside the screen.
   */
  ResetClientPassword: { userId: string; name: string; loginId: string | null };
  /** Credit one client's live account ("Contact your Manager to add funds"). */
  AddClientFunds: { userId: string; name: string; loginId: string | null };
  /** The manager's own profile, password and sessions, and sign-out. */
  ManagerAccount: undefined;
};

/** One route, like the trader drawer: the drawer is a menu, not a second home for screens. */
export type ManagerDrawerParamList = {
  ManagerHome: NavigatorScreenParams<ManagerStackParamList>;
};

/**
 * Signed in with a desk-issued password (AuthUser.mustChangePassword): the
 * one screen RootNavigator mounts until it is replaced.
 */
export type PasswordGateParamList = {
  SetNewPassword: undefined;
};

export type ManagerRootStackParamList = {
  /** Named as the trader root's is, so VerifyEmail's "close" lands here too. */
  Main: NavigatorScreenParams<ManagerDrawerParamList>;
  VerifyEmail: { token?: string } | undefined;
};

/**
 * The signed-out screens. The two that take a token are opened from an
 * email link (forexmt5://reset-password?token=…, forexmt5://verify-email?token=…)
 * through the linking config in RootNavigator.
 */
export type AuthStackParamList = {
  Login: undefined;
  Register: undefined;
  /** The emailed-code reset. `email` carries over what was typed on sign-in. */
  ForgotPassword: { email?: string } | undefined;
  /** The older reset-by-link page. */
  ResetPassword: { token?: string } | undefined;
  VerifyEmail: { token?: string } | undefined;
};
