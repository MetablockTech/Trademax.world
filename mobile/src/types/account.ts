import type { Decimal } from './market';

/**
 * A subscription plan, as the plans endpoint describes it.
 *
 * Every field except id/name is optional on purpose: this catalogue is edited
 * by an admin and has changed shape more than once, and a plan card that
 * renders three of five fields is far better than a screen that throws because
 * a price moved from `monthlyPrice` to `price`.
 */
/** What a plan lets the account do. Null means the server did not say. */
export interface PlanLimits {
  /** Null = unlimited (postpaid tiers). */
  maxAccounts: number | null;
  /** Concurrent logged-in devices. */
  maxDevices: number | null;
  defaultLeverage: number | null;
  withdrawalDailyLimit: string | null;
}

/** The switches a plan turns on. */
export interface PlanPerks {
  /** 0–1, e.g. 0.2 for a fifth off. */
  feeDiscountPercent: number;
  apiAccess: boolean;
  prioritySupport: boolean;
  copyTradingEnabled: boolean;
  customSupport: boolean;
  /** Billed monthly IN ARREARS from usage, not up front. */
  postPaid: boolean;
  maintenanceFee: boolean;
  affiliateBonus: number;
}

/**
 * Usage rates for a postpaid plan.
 *
 * The monthly bill is
 *   max(minimumMonthlyFee, perDevice × devices + perAccount × accounts)
 * which is the only way to explain a $0 headline price honestly.
 */
export interface PostPaidRates {
  perDevicePerMonth: number;
  perAccountPerMonth: number;
  minimumMonthlyFee: number;
  currency: string;
}

export interface Plan {
  id: string;
  code: string;
  name: string;
  description: string | null;
  /** Per month, in `currency`. Null when the plan is free or priced elsewhere. */
  price: number | null;
  /** Per year. Null when the plan is not offered annually. */
  yearlyPrice: number | null;
  currency: string;
  /** Bullet points, whatever the admin wrote into `highlights`. */
  features: string[];
  badge: string | null;
  isPopular: boolean;
  limits: PlanLimits;
  perks: PlanPerks;
  /** Only meaningful when `perks.postPaid`. */
  postPaidRates: PostPaidRates | null;
  sortOrder: number;
}

export interface MySubscription {
  /** Null when the trader has never subscribed. */
  planCode: string | null;
  planName: string | null;
  status: string | null;
  /**
   * When the current period ends.
   *
   * `expiresAt` for a fixed-term plan; `nextBillingAt` for a postpaid one,
   * which has no expiry on purpose — a $0 monthly price would read as
   * lapsed and downgrade the account. This used to read
   * `currentPeriodEnd`, a field the API has never sent, so it was always
   * null and no renewal date was ever shown.
   */
  renewsAt: string | null;
  /** 'expiry' | 'billing' — which of the two the date above came from. */
  renewsKind: 'expiry' | 'billing' | null;
  billingCycle: string | null;
  cancelAtPeriodEnd: boolean;
  /** The wallet plans are billed from — never the bonus wallet. */
  walletBalance: Decimal | null;
  walletCurrency: string;
  autoRenew: boolean;
  isLowBalance: boolean;
}

/* ── Helpdesk ─────────────────────────────────────────────────────── */

export interface ChatMessage {
  id: string;
  body: string;
  /** True when this device's user wrote it. */
  mine: boolean;
  authorName: string | null;
  createdAt: string;
}

/** The categories the server accepts (models/Feedback.js, userController VALID_CATEGORIES). */
export type TicketCategory = 'BUG' | 'FEATURE' | 'UX' | 'SUPPORT' | 'OTHER';

/**
 * A support ticket — one row of the Feedback model, as listMyFeedback sends it
 * (the admin's internal note is stripped server-side). The attachment itself is
 * NOT kept: the list carries every ticket's full data URL, and holding up to
 * fifty of those in memory to show a file name would be a waste.
 */
export interface SupportTicket {
  id: string;
  category: string;
  subject: string;
  message: string;
  /** OPEN | TRIAGED | IN_PROGRESS | RESOLVED | WONT_FIX — unknown ones show as sent. */
  status: string;
  adminReply: string | null;
  repliedAt: string | null;
  attachmentName: string | null;
  /** 1–5 stars from the Feedback page; null when none was given. */
  rating: number | null;
  /** Where the ticket was filed from — the Helpdesk stamps '/helpdesk'. */
  contextPage: string | null;
  createdAt: string | null;
}

/** One Knowledge Base article, as the admin keeps it. */
export interface KbArticle {
  id: string;
  tag: string;
  q: string;
  a: string;
  /** A WEB path ("/wallet") — utils/helpdesk maps it to a screen here. */
  link: string | null;
  /** YouTube / Vimeo / mp4. */
  videoUrl: string | null;
}

/**
 * One line of the Main Wallet ledger, as GET /subscriptions/history sends it.
 * Plans shows only the plan-related ones (utils/billing).
 */
export interface BillingRecord {
  id: string;
  /** SUBSCRIPTION_CHARGE | RENEWAL | REFUND | … (deposits, withdrawals). */
  reason: string;
  note: string | null;
  amount: string;
  currency: string;
  /** DEBIT | CREDIT. */
  transactionType: string;
  status: string;
  createdAt: string | null;
}

export interface Conversation {
  id: string;
  subject: string | null;
  status: string | null;
  unread: number;
  updatedAt: string | null;
}
