import fs from 'fs';
import path from 'path';

import { adaptTicket, serialiseTicket } from '@/api/account.extra.api';
import type { KbArticle, SupportTicket } from '@/types/account';
import {
  TICKET_ATTACHMENT_MAX_DATA_URL,
  TICKET_CATEGORIES,
  TICKET_LIMITS,
  filterKb,
  isHelpdeskTicket,
  kbDestination,
  mergeTicket,
  ticketRef,
  ticketTone,
  validateTicket,
} from '@/utils/helpdesk';

/**
 * The Helpdesk's tickets and knowledge base — the screen's rules, and the
 * server's own rules read from backend/src, so neither side can drift.
 */

const ROOT = path.join(__dirname, '../../..');
const read = (p: string): string => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const USER_CONTROLLER = read('backend/src/controllers/userController.js');

const ticket = (over: Partial<SupportTicket> = {}): SupportTicket => ({
  id: '650000000000000000abcdef', category: 'SUPPORT', subject: 'Withdrawal stuck', message: 'Pending for two days now.',
  status: 'OPEN', adminReply: null, repliedAt: null, attachmentName: null, rating: null, contextPage: '/helpdesk', createdAt: '2026-10-01T08:00:00Z', ...over,
});

describe('the ticket the server accepts (userController submitFeedback)', () => {
  it('categories: exactly the server\'s enum, in its order, each with a label and a hint', () => {
    const server = /const VALID_CATEGORIES = \[([^\]]+)\]/.exec(USER_CONTROLLER)?.[1]?.match(/'(\w+)'/g)?.map((s) => s.slice(1, -1));
    expect(TICKET_CATEGORIES.map((c) => c.value)).toEqual(server);
    expect(TICKET_CATEGORIES).toEqual([
      { value: 'BUG', label: '🐛 Bug Report', hint: 'Something broken or crashing' },
      { value: 'FEATURE', label: '✨ Feature Request', hint: 'New capability or idea' },
      { value: 'UX', label: '🎨 UX / Design', hint: 'Layout, copy, friction points' },
      { value: 'SUPPORT', label: '🤝 Support', hint: 'Account or trade-specific help' },
      { value: 'OTHER', label: '💬 Other', hint: 'General comments' },
    ]);
  });

  it('the form refuses what the server refuses', () => {
    expect(USER_CONTROLLER).toContain(`subject.trim().length < ${TICKET_LIMITS.subjectMin}`);
    expect(USER_CONTROLLER).toContain(`message.trim().length < ${TICKET_LIMITS.messageMin}`);
    expect(USER_CONTROLLER).toContain(`subject.trim().slice(0, ${TICKET_LIMITS.subjectMax})`);
    expect(USER_CONTROLLER).toContain(`message.trim().slice(0, ${TICKET_LIMITS.messageMax})`);
    expect(validateTicket({ category: null, subject: 'abc', message: 'long enough text' })).toBe('Please select a category.');
    expect(validateTicket({ category: 'BUG', subject: ' ab ', message: 'long enough text' })).toBe('Subject too short');
    expect(validateTicket({ category: 'BUG', subject: 'Crash', message: 'too short' })).toBe('Describe your issue (min 10 chars)');
    expect(validateTicket({ category: 'BUG', subject: 'Crash', message: 'The chart crashes on open.' })).toBeNull();
  });

  it('the body is the fields submitFeedback reads, stamped as filed from the Helpdesk', () => {
    const submit = USER_CONTROLLER.slice(USER_CONTROLLER.indexOf('const submitFeedback = '));
    const destructured = /const \{ ([^}]+) \} = req\.body;/.exec(submit)?.[1]?.split(',').map((s) => s.trim()) ?? [];
    expect(destructured).toEqual(['category', 'subject', 'message', 'rating', 'context']);
    const accepted = [...destructured, 'attachment', 'attachmentName'];
    const body = serialiseTicket(
      { category: 'BUG', subject: '  Crash  ', message: ' The chart crashes on open. ', attachment: { dataUrl: 'data:image/jpeg;base64,AAAA', name: 'shot.jpg' } },
      '1.4.0',
    );
    for (const k of Object.keys(body)) expect(accepted).toContain(k);
    expect(body).toEqual({
      category: 'BUG', subject: 'Crash', message: 'The chart crashes on open.',
      context: { page: '/helpdesk', appVersion: '1.4.0' },
      attachment: 'data:image/jpeg;base64,AAAA', attachmentName: 'shot.jpg',
    });
    expect(serialiseTicket({ category: 'OTHER', subject: 'Hello', message: 'Just a general question.', attachment: null }, null))
      .toEqual({ category: 'OTHER', subject: 'Hello', message: 'Just a general question.', context: { page: '/helpdesk' } });
  });

  it('an attachment stays inside the server\'s 3 MB and its image types', () => {
    expect(USER_CONTROLLER).toContain('> 3 * 1024 * 1024');
    expect(Math.floor(TICKET_ATTACHMENT_MAX_DATA_URL * 0.75)).toBeLessThan(3 * 1024 * 1024);
    // pickCompressedImage re-encodes as JPEG — one of the types the server takes.
    expect(USER_CONTROLLER).toMatch(/image\\\/\(png\|jpe\?g\|webp\|gif\)/);
  });
});

describe('My Tickets', () => {
  it('keeps SUPPORT tickets and anything filed from the Helpdesk — not a Bug filed elsewhere', () => {
    expect(isHelpdeskTicket(ticket({ category: 'SUPPORT', contextPage: '/feedback' }))).toBe(true);
    expect(isHelpdeskTicket(ticket({ category: 'BUG', contextPage: '/helpdesk' }))).toBe(true);
    expect(isHelpdeskTicket(ticket({ category: 'BUG', contextPage: '/feedback' }))).toBe(false);
  });

  it('a pushed ticket replaces its row in place, or lands on top when it is new and belongs here', () => {
    const a = ticket({ id: 'a' });
    const b = ticket({ id: 'b' });
    const replied = mergeTicket([a, b], ticket({ id: 'b', status: 'RESOLVED', adminReply: 'Released.' }));
    expect(replied.map((t) => [t.id, t.status])).toEqual([['a', 'OPEN'], ['b', 'RESOLVED']]);
    expect(mergeTicket([a], ticket({ id: 'c' })).map((t) => t.id)).toEqual(['c', 'a']);
    expect(mergeTicket([a], ticket({ id: 'd', category: 'BUG', contextPage: null })).map((t) => t.id)).toEqual(['a']);
  });

  it('adapts a row without holding its attachment — the name is enough to show', () => {
    const t = adaptTicket({
      _id: '650000000000000000abcdef', category: 'bug', subject: 'Crash', message: 'It crashes.', status: 'in_progress',
      attachment: 'data:image/png;base64,QUJD', attachmentName: 'shot.png', context: { page: '/helpdesk' }, createdAt: '2026-10-01T00:00:00Z',
    });
    expect(t).toMatchObject({ id: '650000000000000000abcdef', category: 'BUG', status: 'IN_PROGRESS', attachmentName: 'shot.png', contextPage: '/helpdesk' });
    expect(JSON.stringify(t)).not.toContain('base64');
    expect(ticketRef(t.id)).toBe('#ABCDEF');
    expect([ticketTone('RESOLVED'), ticketTone('WONT_FIX'), ticketTone('IN_PROGRESS'), ticketTone('OPEN')]).toEqual(['up', 'down', 'warning', 'accent']);
  });
});

describe('the knowledge base', () => {
  const kb: KbArticle[] = [
    { id: '1', tag: 'Funds', q: 'How long do withdrawals take?', a: 'UPI: ≤ 2 hours.', link: '/wallet', videoUrl: null },
    { id: '2', tag: 'Risk', q: 'What does Margin Call mean?', a: 'At ≤ 80%…', link: null, videoUrl: 'https://youtu.be/x' },
  ];

  it('searches question, answer and tag, case-insensitive', () => {
    expect(filterKb(kb, 'margin CALL').map((a) => a.id)).toEqual(['2']);
    expect(filterKb(kb, 'funds').map((a) => a.id)).toEqual(['1']);
    expect(filterKb(kb, '  ')).toHaveLength(2);
  });

  it('an article\'s link path lands on the screen that does the job; one with no screen here draws no link', () => {
    expect(kbDestination('/wallet')).toEqual({ kind: 'more', screen: 'Funds' });
    expect(kbDestination('/profile?tab=kyc')).toEqual({ kind: 'more', screen: 'Profile' });
    expect(kbDestination('/trade/')).toEqual({ kind: 'tab', tab: 'Trade' });
    expect(kbDestination('/ib-room')).toBeNull(); // the Partner / IB program is gone
    expect(kbDestination('/download')).toBeNull();
    expect(kbDestination(null)).toBeNull();
  });

  it('the starter articles are the server\'s; the app keeps no copy of its own', () => {
    expect(read('backend/src/controllers/cmsPageController.js')).toContain("q: 'How long do withdrawals take?'");
    for (const f of ['mobile/src/utils/helpdesk.ts', 'mobile/src/components/helpdesk/KnowledgeBaseView.tsx']) {
      expect({ f, hardcoded: read(f).includes('How long do withdrawals take?') }).toEqual({ f, hardcoded: false });
    }
  });
});
