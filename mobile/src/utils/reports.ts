import type { TradingAccount } from '@/types/trading';
import { groupThousands } from '@/utils/format';

/**
 * The Reports screen's decisions, kept pure so each is pinned by a test.
 */

/** positionHistory's `summary`, aggregated by the server over EVERY closed position in scope. */
export interface ReportStats {
  totalTrades: number;
  totalLot: number;
  netPnl: number;
  wins: number;
  losses: number;
}

export const EMPTY_STATS: ReportStats = { totalTrades: 0, totalLot: 0, netPnl: 0, wins: 0, losses: 0 };

const n = (v: unknown): number => {
  const x = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(x) ? x : 0;
};

export const adaptStats = (raw: unknown): ReportStats => {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    totalTrades: n(r.totalTrades),
    totalLot: n(r.totalLot),
    netPnl: n(r.netPnl),
    wins: n(r.wins),
    losses: n(r.losses),
  };
};

/**
 * Win rate as the web computes it: winners over DECIDED trades (break-even
 * ones are left out of the denominator), one decimal, "0" with none.
 */
export const winRate = (s: Pick<ReportStats, 'wins' | 'losses'>): string => {
  const decided = s.wins + s.losses;
  return decided ? ((s.wins / decided) * 100).toFixed(1) : '0';
};

/**
 * The currency a P&L total may be shown in.
 *
 * One account: its own. Every account: theirs only when they all share one —
 * the web stamps the sum "$" whatever the accounts hold, and a dollar sign on
 * dollars plus rupees is a number nobody earned. Null means show the figure
 * without a currency and say why.
 */
export const reportCurrency = (
  accounts: readonly Pick<TradingAccount, 'id' | 'baseCurrency'>[],
  accountId: string | null,
): string | null => {
  if (accountId) return accounts.find((a) => a.id === accountId)?.baseCurrency || null;
  const set = new Set(accounts.map((a) => (a.baseCurrency || '').toUpperCase()).filter(Boolean));
  return set.size === 1 ? [...set][0]! : null;
};

/** "+1,234.50" / "-12.00" — a total with no currency to stamp it with. */
export const plainSigned = (value: number): string => {
  const sign = value > 0 ? '+' : value < 0 ? '-' : '';
  return `${sign}${groupThousands(Math.abs(value).toFixed(2))}`;
};

/* ── Exports ─────────────────────────────────────────────────────────── */

export type ExportKind = 'orders' | 'positions' | 'ledger';

/** The web's three downloads, its labels and file names. */
export const EXPORTS: readonly { kind: ExportKind; label: string; file: string }[] = [
  { kind: 'orders', label: 'Orders CSV', file: 'orders.csv' },
  { kind: 'positions', label: 'Positions CSV', file: 'positions.csv' },
  { kind: 'ledger', label: 'Ledger CSV', file: 'ledger.csv' },
];

/**
 * dd/mm/yyyy (or dd/mm/yy, with / . or -) into a calendar day, or null.
 * Strict: 31/02 is refused rather than rolled into March.
 */
export const parseDay = (raw: string): Date | null => {
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(raw.trim());
  if (!m) return null;
  const day = Number(m[1]);
  const month = Number(m[2]);
  const year = Number(m[3]) < 100 ? 2000 + Number(m[3]) : Number(m[3]);
  const d = new Date(year, month - 1, day);
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) return null;
  return d;
};

/**
 * Reports.jsx exportParams(): the account, and the From day from its local
 * midnight and the To day to its local 23:59:59, both as ISO instants. Empty
 * fields are left out — "all accounts", "from the start", "up to now".
 */
export const exportParams = (f: { accountId: string | null; from: Date | null; to: Date | null }): Record<string, string> => {
  const p: Record<string, string> = {};
  if (f.accountId) p.accountId = f.accountId;
  if (f.from) p.from = new Date(f.from.getFullYear(), f.from.getMonth(), f.from.getDate(), 0, 0, 0).toISOString();
  if (f.to) p.to = new Date(f.to.getFullYear(), f.to.getMonth(), f.to.getDate(), 23, 59, 59).toISOString();
  return p;
};

/**
 * Why a date range cannot be exported, or null. The web's date inputs stop
 * To before From with min/max; typed dates need saying.
 */
export const rangeError = (fromText: string, toText: string): string | null => {
  const from = fromText.trim() ? parseDay(fromText) : null;
  const to = toText.trim() ? parseDay(toText) : null;
  if (fromText.trim() && !from) return 'From is not a date — use dd/mm/yyyy.';
  if (toText.trim() && !to) return 'To is not a date — use dd/mm/yyyy.';
  if (from && to && from.getTime() > to.getTime()) return 'From must be on or before To.';
  return null;
};

/**
 * The most a CSV handed to the share sheet may carry. Android passes shared
 * text through a ~1 MB binder buffer (UTF-16, so about half a million
 * characters); past that the share fails outright, so a larger export is
 * refused with a way forward instead.
 */
export const MAX_SHARE_CHARS = 400_000;

/** Status colours of the Recent Order Activity table. */
export const orderStatusTone = (status: string): 'up' | 'down' | 'tertiary' | 'warning' => {
  const s = status.toUpperCase();
  if (s === 'FILLED') return 'up';
  if (s === 'REJECTED') return 'down';
  if (s === 'CANCELLED' || s === 'CANCELED') return 'tertiary';
  return 'warning';
};
