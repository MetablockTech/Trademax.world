import type { SupportTicket, TicketCategory } from '@/types/account';
import { TICKET_LIMITS } from '@/utils/helpdesk';

/**
 * The Feedback screen's decisions, kept pure so each is pinned by a test.
 * The categories are the Helpdesk's list (utils/helpdesk TICKET_CATEGORIES):
 * both file the same kind of ticket.
 */

/** The web's starting category: most feedback is an idea, not a fault. */
export const FEEDBACK_DEFAULT_CATEGORY: TicketCategory = 'FEATURE';

/** StarPicker's titles, index = stars. */
export const RATING_TITLES = ['', 'Very poor', 'Poor', 'Average', 'Good', 'Excellent'] as const;

/**
 * Feedback.jsx submit()'s refusals, in its words. Null when it may be sent.
 * The 4000-character ceiling is not a message: the web disables Send instead.
 */
export const validateFeedback = (f: { subject: string; message: string }): string | null => {
  if (f.subject.trim().length < TICKET_LIMITS.subjectMin) return 'Subject too short';
  if (f.message.trim().length < TICKET_LIMITS.messageMin) return 'Message too short (min 10 chars)';
  return null;
};

/** Tapping the lit star again clears the rating (StarPicker). */
export const nextRating = (current: number, tapped: number): number => (current === tapped ? 0 : tapped);

/** "★★★" for a row's rating, "" for none. */
export const ratingStars = (rating: number | null): string => (rating ? '★'.repeat(rating) : '');

/**
 * A `user:tickets` push merged into Your Submissions: the matching row is
 * updated in place, an unknown one goes on top. Unlike the Helpdesk's list,
 * every ticket belongs here — the web lists all of the user's submissions.
 */
export const mergeFeedback = (list: readonly SupportTicket[], incoming: SupportTicket): SupportTicket[] => {
  const i = list.findIndex((t) => t.id === incoming.id);
  if (i === -1) return [incoming, ...list];
  const next = [...list];
  next[i] = { ...list[i], ...incoming } as SupportTicket;
  return next;
};
