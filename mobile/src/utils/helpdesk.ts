import type { KbArticle, SupportTicket, TicketCategory } from '@/types/account';
import { webDestination, type WebDestination } from '@/utils/webRoutes';

/**
 * The Helpdesk's decisions, kept pure so each is pinned by a test.
 *
 * ── WHAT IS NOT HERE ──────────────────────────────────────────────────
 * The knowledge base's articles. They live in the admin's Knowledge Base
 * (backend cmsPageController), and the app shows the server's list as it is.
 * ──────────────────────────────────────────────────────────────────────
 */

/**
 * The categories, in the web's order and words (constants/ticketCategories.js).
 * They mirror the server's enum — not content an admin edits — and a test
 * reads that enum from backend source, so the two cannot drift.
 */
export const TICKET_CATEGORIES: readonly { value: TicketCategory; label: string; hint: string }[] = [
  { value: 'BUG', label: '🐛 Bug Report', hint: 'Something broken or crashing' },
  { value: 'FEATURE', label: '✨ Feature Request', hint: 'New capability or idea' },
  { value: 'UX', label: '🎨 UX / Design', hint: 'Layout, copy, friction points' },
  { value: 'SUPPORT', label: '🤝 Support', hint: 'Account or trade-specific help' },
  { value: 'OTHER', label: '💬 Other', hint: 'General comments' },
];

/** The server's own limits (userController submitFeedback). */
export const TICKET_LIMITS = { subjectMin: 3, subjectMax: 200, messageMin: 10, messageMax: 4000 } as const;

/**
 * A ticket attachment's data URL ceiling. The server takes up to 3 MB
 * decoded; aiming at 2 MB of data URL keeps the upload light on a phone link,
 * and the compression ladder normally lands far under it.
 */
export const TICKET_ATTACHMENT_MAX_DATA_URL = 2 * 1024 * 1024;

/** The form's checks, in the web's order and words. Null = ready to send. */
export const validateTicket = (t: { category: TicketCategory | null; subject: string; message: string }): string | null => {
  if (!t.category) return 'Please select a category.';
  if (t.subject.trim().length < TICKET_LIMITS.subjectMin) return 'Subject too short';
  if (t.message.trim().length < TICKET_LIMITS.messageMin) return 'Describe your issue (min 10 chars)';
  return null;
};

/**
 * Which of the trader's tickets belong under My Tickets: SUPPORT ones, and
 * any ticket filed FROM the Helpdesk whatever its category. The web lists
 * SUPPORT only — so a Bug report opened from its own New Ticket form vanished
 * from the list it was filed into.
 */
export const isHelpdeskTicket = (t: Pick<SupportTicket, 'category' | 'contextPage'>): boolean =>
  t.category === 'SUPPORT' || t.contextPage === '/helpdesk';

/** A ticket pushed on `user:tickets`: replace it in place, or add it on top if it belongs here. */
export const mergeTicket = (list: readonly SupportTicket[], incoming: SupportTicket): SupportTicket[] => {
  const i = list.findIndex((t) => t.id === incoming.id);
  if (i === -1) return isHelpdeskTicket(incoming) ? [incoming, ...list] : [...list];
  const next = [...list];
  next[i] = { ...list[i], ...incoming } as SupportTicket;
  return next;
};

export type TicketTone = 'accent' | 'warning' | 'up' | 'down';

/** Status colours as the web's STATUS_STYLES (info / primary / warn / bull / bear). */
export const ticketTone = (status: string): TicketTone => {
  if (status === 'RESOLVED') return 'up';
  if (status === 'WONT_FIX') return 'down';
  if (status === 'IN_PROGRESS') return 'warning';
  return 'accent';
};

export const ticketStatusLabel = (status: string): string => status.replace(/_/g, ' ');

/** The web's short reference — the last six of the id, upper-cased. */
export const ticketRef = (id: string): string => `#${id.slice(-6).toUpperCase()}`;

/** Question, answer or tag, case-insensitive (Helpdesk.jsx filteredKb). */
export const filterKb = (articles: readonly KbArticle[], search: string): KbArticle[] => {
  const q = search.trim().toLowerCase();
  if (!q) return [...articles];
  return articles.filter(
    (a) => a.q.toLowerCase().includes(q) || a.a.toLowerCase().includes(q) || a.tag.toLowerCase().includes(q),
  );
};

/**
 * Where an article's "Go to …" link lands in this app. Articles carry WEB
 * paths (an admin writes "/wallet"); each maps to the screen that does the
 * same job here — the one table in utils/webRoutes, shared with news and the
 * admin's pages. A path with no screen answers null and the link is not
 * drawn: a link that opens nothing reads as a broken feature.
 */
export type KbDestination = WebDestination;

export const kbDestination = (link: string | null): KbDestination | null => webDestination(link);
