import { ENDPOINTS } from '@/constants/env';
import type {
  BillingRecord,
  ChatMessage,
  Conversation,
  KbArticle,
  MySubscription,
  Plan,
  PlanLimits,
  PlanPerks,
  PostPaidRates,
  SupportTicket,
  TicketCategory,
} from '@/types/account';

import { get, post } from './client';

/**
 * Plans and helpdesk.
 *
 * Both endpoints are shared with a web client and both have shapes an admin
 * can change, so everything below reads defensively and falls back rather than
 * throwing. A plan card missing its price is a worse card; a plans screen that
 * throws is no screen at all.
 */

const str = (v: unknown, fallback = ''): string =>
  (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : fallback);

const num = (v: unknown): number | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
};

const id = (raw: Record<string, unknown>): string => str(raw._id) || str(raw.id) || '';

const rowsOf = (body: unknown, ...keys: string[]): Record<string, unknown>[] => {
  if (Array.isArray(body)) return body as Record<string, unknown>[];
  if (body && typeof body === 'object') {
    const env = body as Record<string, unknown>;
    for (const key of [...keys, 'items', 'data', 'rows']) {
      if (Array.isArray(env[key])) return env[key] as Record<string, unknown>[];
    }
  }
  return [];
};

const obj = (v: unknown): Record<string, unknown> =>
  (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;

const bool = (v: unknown): boolean => v === true;

/** A number, or 0 — for a rate or a percentage where absent means none. */
const rate = (v: unknown): number => num(v) ?? 0;

/**
 * The bullet points shown on a plan card.
 *
 * `highlights` is the field the schema comments describe as "Display in
 * pricing page UI", and it is what an admin writes. It was never read:
 * `featuresOf` tested `Array.isArray(raw.features)`, but `features` on this
 * model is an OBJECT of switches, so that branch was always false and the
 * fallback looked for four *Label fields that do not exist on the schema
 * either. Every plan therefore rendered with no bullets at all.
 *
 * The older array shape is still accepted, because a catalogue edited by
 * hand is exactly the kind of thing that carries both.
 */
const highlightsOf = (raw: Record<string, unknown>): string[] => {
  if (Array.isArray(raw.highlights)) {
    return raw.highlights.map((f) => str(f)).filter(Boolean);
  }
  if (Array.isArray(raw.features)) {
    return raw.features.map((f) => str(f)).filter(Boolean);
  }
  return [];
};

const limitsOf = (raw: Record<string, unknown>): PlanLimits => {
  const l = obj(raw.limits);
  return {
    // null is UNLIMITED here, not unknown — the schema says so for
    // postpaid tiers, and rendering it as 0 would read as "none allowed".
    maxAccounts: num(l.maxAccounts),
    maxDevices: num(l.maxDevices),
    defaultLeverage: num(l.defaultLeverage),
    withdrawalDailyLimit: str(l.withdrawalDailyLimit) || null,
  };
};

const perksOf = (raw: Record<string, unknown>): PlanPerks => {
  const f = obj(raw.features);
  return {
    feeDiscountPercent: rate(f.feeDiscountPercent),
    apiAccess: bool(f.apiAccess),
    prioritySupport: bool(f.prioritySupport),
    copyTradingEnabled: bool(f.copyTradingEnabled),
    customSupport: bool(f.customSupport),
    postPaid: bool(f.postPaid),
    maintenanceFee: bool(f.maintenanceFee),
    affiliateBonus: rate(f.affiliateBonus),
  };
};

const postPaidOf = (raw: Record<string, unknown>, isPostPaid: boolean): PostPaidRates | null => {
  if (!isPostPaid) return null;
  const r = obj(raw.postPaidRates);
  return {
    perDevicePerMonth: rate(r.perDevicePerMonth),
    perAccountPerMonth: rate(r.perAccountPerMonth),
    minimumMonthlyFee: rate(r.minimumMonthlyFee),
    currency: str(r.currency, 'USD').toUpperCase(),
  };
};

const adaptPlan = (raw: Record<string, unknown>): Plan => {
  const perks = perksOf(raw);
  return {
    id: id(raw),
    code: str(raw.code).toUpperCase(),
    name: str(raw.name, 'Plan'),
    description: str(raw.description) || null,
    // Several names have carried the monthly price over time; the first
    // that parses wins rather than one being assumed.
    price: num(raw.monthlyPrice) ?? num(raw.price) ?? num(raw.amount),
    yearlyPrice: num(raw.yearlyPrice),
    currency: str(raw.currency, 'USD').toUpperCase(),
    features: highlightsOf(raw),
    badge: str(raw.badge) || null,
    isPopular: raw.isPopular === true || raw.isRecommended === true || /popular/i.test(str(raw.badge)),
    limits: limitsOf(raw),
    perks,
    postPaidRates: postPaidOf(raw, perks.postPaid),
    sortOrder: num(raw.sortOrder) ?? 0,
  };
};

export const plansApi = {
  /**
   * The Main Wallet ledger the web Plans page reads its Billing history from
   * (limit 100). Non-fatal there and here: Plans still loads without it.
   */
  async history(): Promise<BillingRecord[]> {
    const body = await get<unknown>(
      `${ENDPOINTS.subscription.replace(/\/me$/, '')}/history`,
      { params: { limit: 100 } },
      'plans.history',
    );
    return rowsOf(body).map((r) => ({
      id: id(r),
      reason: str(r.reason).toUpperCase(),
      note: str(r.note) || null,
      amount: str(r.amount) || '0',
      currency: str(r.currency).toUpperCase() || 'USD',
      transactionType: str(r.transactionType).toUpperCase(),
      status: str(r.status).toUpperCase() || 'SUCCESS',
      createdAt: str(r.createdAt) || null,
    }));
  },

  async list(): Promise<Plan[]> {
    const body = await get<unknown>(ENDPOINTS.plans, {}, 'plans.list');
    return rowsOf(body, 'plans').map(adaptPlan);
  },

  async mine(): Promise<MySubscription> {
    const body = await get<Record<string, unknown>>(ENDPOINTS.subscription, {}, 'plans.mine');
    const env = body ?? {};
    const sub = (env.subscription ?? {}) as Record<string, unknown>;
    const effective = (env.effectivePlan ?? {}) as Record<string, unknown>;
    const wallet = (env.subscriptionWallet ?? {}) as Record<string, unknown>;
    const populated = (sub.planId ?? {}) as Record<string, unknown>;

    return {
      // The EFFECTIVE plan wins over the stored one: a lapsed payment
      // downgrades what the account can actually do, and showing the plan the
      // trader once bought would explain none of the limits they are hitting.
      planCode: str(effective.code) || str(populated.code) || str(sub.planCode) || null,
      planName: str(effective.name) || str(populated.name) || null,
      status: str(sub.status) || null,
      // `expiresAt` for a fixed-term plan, `nextBillingAt` for a postpaid
      // one — which has no expiry on purpose, because a $0 monthly price
      // would read as lapsed and downgrade the account. This read
      // `currentPeriodEnd`, which the API has never sent, so it was always
      // null and no renewal date was ever shown.
      renewsAt: str(sub.expiresAt) || str(sub.nextBillingAt) || null,
      renewsKind: str(sub.expiresAt) ? 'expiry' : str(sub.nextBillingAt) ? 'billing' : null,
      billingCycle: str(sub.billingCycle) || null,
      cancelAtPeriodEnd: sub.cancelAtPeriodEnd === true,
      walletBalance: str(wallet.balance) || null,
      walletCurrency: str(wallet.currency, 'USD').toUpperCase(),
      autoRenew: wallet.autoRenew === true,
      isLowBalance: wallet.isLowBalance === true,
    };
  },

  async subscribe(planCode: string, billingCycle = 'MONTHLY'): Promise<void> {
    await post<void>(
      `${ENDPOINTS.subscription.replace(/\/me$/, '')}/subscribe`,
      { planCode, billingCycle },
      {},
      'plans.subscribe',
    );
  },

  async cancel(reason = 'User requested'): Promise<void> {
    await post<void>(
      `${ENDPOINTS.subscription.replace(/\/me$/, '')}/cancel`,
      { reason },
      {},
      'plans.cancel',
    );
  },
};

/* ── Helpdesk ─────────────────────────────────────────────────────── */

const adaptConversation = (raw: Record<string, unknown>): Conversation => ({
  id: id(raw),
  subject: str(raw.subject) || null,
  status: str(raw.status) || null,
  unread: Number(raw.unread ?? raw.unreadCount ?? 0) || 0,
  updatedAt: str(raw.updatedAt) || null,
});

const adaptMessage = (raw: Record<string, unknown>, myUserId: string): ChatMessage => {
  const author = str(raw.senderId) || str(raw.userId) || str(raw.authorId);
  return {
    id: id(raw),
    body: str(raw.body) || str(raw.message) || str(raw.text),
    // Compared against the signed-in id rather than trusting a `mine` flag the
    // server does not send — getting this wrong puts support's replies on the
    // trader's side of the thread.
    mine: !!author && !!myUserId && author === myUserId,
    authorName: str(raw.senderName) || str(raw.authorName) || null,
    createdAt: str(raw.createdAt),
  };
};

/** A 1–5 rating as the server validates it (whole stars), else none. */
const stars = (v: unknown): number | null => {
  const n = num(v);
  return n !== null && Number.isInteger(n) && n >= 1 && n <= 5 ? n : null;
};

/** Also adapts a ticket pushed on `user:tickets`. */
export const adaptTicket = (raw: Record<string, unknown>): SupportTicket => {
  const context = (raw.context && typeof raw.context === 'object' ? raw.context : {}) as Record<string, unknown>;
  return {
    id: id(raw),
    category: str(raw.category).toUpperCase() || 'OTHER',
    subject: str(raw.subject),
    message: str(raw.message),
    status: str(raw.status).toUpperCase() || 'OPEN',
    adminReply: str(raw.adminReply) || null,
    repliedAt: str(raw.repliedAt) || null,
    attachmentName: raw.attachment ? str(raw.attachmentName) || 'attachment' : null,
    rating: stars(raw.rating),
    contextPage: str(context.page) || null,
    createdAt: str(raw.createdAt) || null,
  };
};

const adaptKbArticle = (raw: Record<string, unknown>, index: number): KbArticle => ({
  id: str(raw.id) || `kb-${index}`,
  tag: str(raw.tag) || 'General',
  q: str(raw.q),
  a: str(raw.a),
  link: str(raw.link) || null,
  videoUrl: str(raw.videoUrl) || null,
});

/** What a new ticket carries — exactly the fields submitFeedback reads. */
export interface NewTicket {
  category: TicketCategory;
  subject: string;
  message: string;
  /** `data:image/jpeg;base64,…` (services/proofImage), or none. */
  attachment: { dataUrl: string; name: string } | null;
  /** The Feedback page's optional 1–5 stars. Absent: no rating key is sent (the Helpdesk form has none). */
  rating?: number | null;
  /** The page it was filed from — '/helpdesk' unless said otherwise. */
  page?: '/helpdesk' | '/feedback';
}

/**
 * The body submitFeedback reads: `{ category, subject, message, context }` and
 * the optional `attachment` / `attachmentName`. `context.page` is '/helpdesk',
 * as the web form stamps it — that is how My Tickets finds a ticket filed here
 * whatever its category — and `appVersion` tells support which build sent it.
 */
export const serialiseTicket = (ticket: NewTicket, appVersion: string | null): Record<string, unknown> => ({
  category: ticket.category,
  subject: ticket.subject.trim(),
  message: ticket.message.trim(),
  ...(ticket.rating !== undefined ? { rating: ticket.rating || null } : {}),
  context: { page: ticket.page ?? '/helpdesk', ...(appVersion ? { appVersion } : {}) },
  ...(ticket.attachment ? { attachment: ticket.attachment.dataUrl, attachmentName: ticket.attachment.name } : {}),
});

export const helpdeskApi = {
  /** The trader's tickets, newest first (the server keeps the latest 50). */
  async tickets(): Promise<SupportTicket[]> {
    const body = await get<unknown>(ENDPOINTS.feedback, {}, 'helpdesk.tickets');
    return rowsOf(body, 'items').map(adaptTicket);
  },

  async openTicket(ticket: NewTicket, appVersion: string | null): Promise<void> {
    await post<void>(ENDPOINTS.feedback, serialiseTicket(ticket, appVersion), {}, 'helpdesk.openTicket');
  },

  /**
   * The Knowledge Base, as the admin keeps it — starter articles included
   * (they moved off the clients into the admin's list). An article without a
   * question or an answer is not shown.
   */
  async knowledgeBase(): Promise<KbArticle[]> {
    const body = await get<{ articles?: unknown }>(ENDPOINTS.knowledgeBase, {}, 'helpdesk.knowledgeBase');
    const rows = Array.isArray(body?.articles) ? (body.articles as Record<string, unknown>[]) : [];
    return rows.map(adaptKbArticle).filter((a) => a.q && a.a);
  },

  /** The trader's own conversation, opened if it does not exist yet. */
  async myConversation(): Promise<Conversation | null> {
    const body = await get<Record<string, unknown>>(
      `${ENDPOINTS.chat}/conversation`,
      {},
      'helpdesk.conversation',
    );
    const raw = (body?.conversation ?? body) as Record<string, unknown> | undefined;
    if (!raw || !id(raw)) return null;
    return adaptConversation(raw);
  },

  async open(): Promise<Conversation | null> {
    const body = await post<Record<string, unknown>>(
      `${ENDPOINTS.chat}/conversations/open`,
      {},
      {},
      'helpdesk.open',
    );
    const raw = (body?.conversation ?? body) as Record<string, unknown> | undefined;
    if (!raw || !id(raw)) return null;
    return adaptConversation(raw);
  },

  async messages(conversationId: string, myUserId: string): Promise<ChatMessage[]> {
    const body = await get<unknown>(
      `${ENDPOINTS.chat}/conversations/${encodeURIComponent(conversationId)}/messages`,
      {},
      'helpdesk.messages',
    );
    return rowsOf(body, 'messages').map((m) => adaptMessage(m, myUserId));
  },

  /**
   * Post a message.
   *
   * The field is `text`, which is what chatController reads off the body and
   * what chatService trims before deciding the message is empty. This used to
   * send `{ body }` — a name taken from the app's own ChatMessage type rather
   * than from the API — so the server saw no text at all and refused every
   * message with "Message is empty". The parameter is named `text` too now,
   * because `body` also means "the request body" and that is how the two got
   * confused in the first place.
   */
  async send(conversationId: string, text: string): Promise<void> {
    await post<void>(
      `${ENDPOINTS.chat}/conversations/${encodeURIComponent(conversationId)}/messages`,
      { text },
      {},
      'helpdesk.send',
    );
  },
};
