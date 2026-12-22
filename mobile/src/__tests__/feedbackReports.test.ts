import fs from 'fs';
import path from 'path';

jest.mock('@/api/client', () => ({ get: jest.fn(), post: jest.fn(), put: jest.fn(), patch: jest.fn(), del: jest.fn() }));

/* eslint-disable import/first */
import { adaptTicket, serialiseTicket } from '@/api/account.extra.api';
import { get } from '@/api/client';
import { reportsApi } from '@/api/reports.api';
import type { SupportTicket } from '@/types/account';
import { FEEDBACK_DEFAULT_CATEGORY, mergeFeedback, nextRating, ratingStars, RATING_TITLES, validateFeedback } from '@/utils/feedback';
import { EXPORTS, adaptStats, exportParams, parseDay, plainSigned, rangeError, reportCurrency, winRate } from '@/utils/reports';
/* eslint-enable import/first */

/**
 * Leave Feedback and Reports — their rules, with the server's side read from
 * backend/src so neither can drift.
 */

const ROOT = path.join(__dirname, '../../..');
const read = (p: string): string => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const USER_CTRL = read('backend/src/controllers/userController.js');
const REPORT_ROUTES = read('backend/src/routes/reports.js');
const DASHBOARD_CTRL = read('backend/src/controllers/dashboardController.js');
const EXPORT_CTRL = read('backend/src/controllers/exportController.js');
/** backend utils/dateRange.js, run as shipped (CommonJS, no imports). */
const { dateRangeFilter } = (() => {
  const mod = { exports: {} as Record<string, unknown> };
  // eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func
  new Function('module', 'exports', read('backend/src/utils/dateRange.js'))(mod, mod.exports);
  return mod.exports as { dateRangeFilter: (from: string, to: string) => { $gte?: Date; $lt?: Date } | null };
})();

const ticket = (over: Partial<SupportTicket>): SupportTicket => ({
  id: 't1', category: 'FEATURE', subject: 'Dark mode', message: 'Please add a dark chart.', status: 'OPEN',
  adminReply: null, repliedAt: null, attachmentName: null, rating: null, contextPage: '/feedback', createdAt: null, ...over,
});

describe('Leave Feedback', () => {
  it('starts on a category the server accepts, and says what is too short', () => {
    expect(FEEDBACK_DEFAULT_CATEGORY).toBe('FEATURE');
    expect(USER_CTRL).toContain("const VALID_CATEGORIES = ['BUG', 'FEATURE', 'UX', 'SUPPORT', 'OTHER'];");
    expect(validateFeedback({ subject: 'ab', message: 'long enough message' })).toBe('Subject too short');
    expect(validateFeedback({ subject: 'Fine', message: 'short' })).toBe('Message too short (min 10 chars)');
    expect(validateFeedback({ subject: ' Dark ', message: '  ten chars!  ' })).toBeNull();
  });

  it('sends rating and page — and the Helpdesk body is unchanged', () => {
    const body = serialiseTicket({ category: 'FEATURE', subject: ' Dark ', message: ' A dark chart please ', attachment: null, rating: 4, page: '/feedback' }, '2.1.0');
    expect(body).toEqual({ category: 'FEATURE', subject: 'Dark', message: 'A dark chart please', rating: 4, context: { page: '/feedback', appVersion: '2.1.0' } });
    // No stars → rating null.
    expect(serialiseTicket({ category: 'BUG', subject: 'x', message: 'y', attachment: null, rating: 0, page: '/feedback' }, null)).toMatchObject({ rating: null });
    // The Helpdesk form has no rating at all: no key is sent.
    expect('rating' in serialiseTicket({ category: 'BUG', subject: 'x', message: 'y', attachment: null }, null)).toBe(false);
  });

  it("keeps the server's rating rule: whole stars 1–5, anything else is none", () => {
    expect(USER_CTRL).toContain("if (!Number.isInteger(n) || n < 1 || n > 5) throw new AppError('Rating must be 1-5', 400);");
    expect([3, '5', 0, 6, 2.5, null].map((r) => adaptTicket({ _id: 'x', rating: r }).rating)).toEqual([3, 5, null, null, null, null]);
  });

  it('the star picker clears on a second tap, and names each star', () => {
    expect(nextRating(0, 3)).toBe(3);
    expect(nextRating(3, 3)).toBe(0);
    expect(RATING_TITLES).toEqual(['', 'Very poor', 'Poor', 'Average', 'Good', 'Excellent']);
    expect(ratingStars(3)).toBe('★★★');
    expect(ratingStars(null)).toBe('');
  });

  it('a live update merges into its row, and an unknown ticket of ANY category goes on top', () => {
    const list = [ticket({ id: 'a' }), ticket({ id: 'b' })];
    expect(mergeFeedback(list, ticket({ id: 'b', status: 'RESOLVED', adminReply: 'Shipped' }))[1]).toMatchObject({ status: 'RESOLVED', adminReply: 'Shipped' });
    expect(mergeFeedback(list, ticket({ id: 'c', category: 'BUG', contextPage: null })).map((t) => t.id)).toEqual(['c', 'a', 'b']);
  });
});

describe('Reports', () => {
  it("win rate is the server dashboard's: winners over decided trades, one decimal", () => {
    // Lifted from dashboardController, so the two figures cannot disagree.
    const src = /(const decided = winningLive\.length \+ losingLive\.length;\s*const winRate = [^;]+;)/.exec(DASHBOARD_CTRL)?.[1];
    expect(src).toBeTruthy();
    expect(DASHBOARD_CTRL).toContain('winRate: winRate != null ? Number(winRate.toFixed(1)) : null,');
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const server = new Function('winningLive', 'losingLive', `${src}\nreturn winRate;`) as (w: unknown[], l: unknown[]) => number | null;
    const rows = (n: number): unknown[] => Array.from({ length: n });
    for (const [w, l, shown] of [[3, 1, '75.0'], [1, 2, '33.3'], [7, 0, '100.0'], [2, 5, '28.6']] as const) {
      expect(winRate({ wins: w, losses: l })).toBe(shown);
      expect(Number(shown)).toBe(Number(server(rows(w), rows(l))!.toFixed(1)));
    }
    // Nothing decided: the server sends null, the screen shows 0.
    expect(server([], [])).toBeNull();
    expect(winRate({ wins: 0, losses: 0 })).toBe('0');
  });

  it('export dates: From at local midnight, To at 23:59:59, both ISO — the whole of both days on the server', () => {
    const from = parseDay('01/04/2026')!;
    const to = parseDay('31/3/27')!;
    expect(exportParams({ accountId: 'a1', from, to })).toEqual({
      accountId: 'a1',
      from: new Date('2026-04-01T00:00:00').toISOString(),
      to: new Date('2027-03-31T23:59:59').toISOString(),
    });
    expect(exportParams({ accountId: null, from: null, to: null })).toEqual({});
    // Every export snaps the range to whole local days (utils/dateRange).
    expect(EXPORT_CTRL.match(/applyDateRange\(filter, '\w+', from, to\);/g)).toHaveLength(3);
    const sent = exportParams({ accountId: null, from, to });
    expect(dateRangeFilter(sent.from!, sent.to!)).toEqual({
      $gte: new Date(2026, 3, 1),
      $lt: new Date(2027, 3, 1),
    });
  });

  it('typed dates are strict, and a backwards range is refused before the request', () => {
    expect(parseDay('31/02/2026')).toBeNull();
    expect(parseDay('2026-02-01')).toBeNull();
    expect(rangeError('', '')).toBeNull();
    expect(rangeError('10/10/2026', '01/10/2026')).toBe('From must be on or before To.');
    expect(rangeError('99/99/99', '')).toMatch(/From is not a date/);
  });

  it('the three CSVs are the routes the server serves', async () => {
    for (const x of EXPORTS) expect(REPORT_ROUTES).toContain(`router.get('/export/${x.kind}.csv'`);
    (get as jest.Mock).mockResolvedValue('Date,Symbol\n');
    expect(await reportsApi.exportCsv('ledger', { from: 'x' })).toBe('Date,Symbol\n');
    expect((get as jest.Mock).mock.calls[0]![0]).toBe('/api/reports/export/ledger.csv');
  });

  it('a total carries a currency only when every account in scope shares one', () => {
    const accts = [{ id: 'a', baseCurrency: 'USD' }, { id: 'b', baseCurrency: 'INR' }];
    expect(reportCurrency(accts, 'b')).toBe('INR');
    expect(reportCurrency(accts, null)).toBeNull();
    expect(reportCurrency([{ id: 'a', baseCurrency: 'usd' }, { id: 'c', baseCurrency: 'USD' }], null)).toBe('USD');
    expect(plainSigned(1234.5)).toBe('+1,234.50');
    expect(plainSigned(-12)).toBe('-12.00');
    expect(adaptStats({ netPnl: '12.5', wins: 2 })).toEqual({ totalTrades: 0, totalLot: 0, netPnl: 12.5, wins: 2, losses: 0 });
  });
});
