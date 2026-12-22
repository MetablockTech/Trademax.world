import { ENDPOINTS } from '@/constants/env';
import type { BonusWallet, MainWallet, WalletTxn } from '@/types/wallet';

import { get, post } from './client';

/**
 * The two user-level wallets that sit beside the trading accounts, and the
 * dashboard figures the web's Account Overview reads.
 *
 * "Main Wallet" is the subscription wallet under another name — the web
 * renamed it, the API kept `/subscription-wallet`. Plans renew from it. The
 * Bonus Wallet receives bonus credits; it is withdrawn from and transferred
 * out of, never deposited into.
 */

const str = (v: unknown, fallback = ''): string =>
  (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : fallback);

const text = (v: unknown): string | null => {
  const s = str(v).trim();
  return s === '' ? null : s;
};

const dec = (v: unknown, fallback = '0'): string => {
  if (typeof v === 'string' && v.trim() !== '') return v;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return fallback;
};

/** A number, or null when the field is absent — "unknown" is not zero. */
const numOrNull = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

const obj = (v: unknown): Record<string, unknown> =>
  (v && typeof v === 'object' && !Array.isArray(v) ? v : {}) as Record<string, unknown>;

const rowsOf = (body: unknown): Record<string, unknown>[] => {
  if (Array.isArray(body)) return body as Record<string, unknown>[];
  const env = obj(body);
  for (const key of ['items', 'data', 'rows']) {
    if (Array.isArray(env[key])) return env[key] as Record<string, unknown>[];
  }
  return [];
};

const adaptTxn = (raw: Record<string, unknown>): WalletTxn => ({
  id: str(raw._id) || str(raw.id),
  transactionType: str(raw.transactionType, 'CREDIT').toUpperCase(),
  reason: str(raw.reason),
  note: text(raw.note),
  planCode: text(raw.planCode),
  billingCycle: text(raw.billingCycle),
  amount: dec(raw.amount),
  balanceAfter: raw.balanceAfter === null || raw.balanceAfter === undefined ? null : dec(raw.balanceAfter),
  // The web renders a missing status as SUCCESS; the rows are ledger
  // postings and a posting that exists has happened.
  status: str(raw.status, 'SUCCESS').toUpperCase(),
  createdAt: str(raw.createdAt),
});

export const adaptMainWallet = (raw: Record<string, unknown>): MainWallet => ({
  balance: dec(raw.balance),
  currency: str(raw.currency, 'USD').toUpperCase(),
  autoRenew: raw.autoRenew === true,
  gracePeriodDays: numOrNull(raw.gracePeriodDays) ?? 0,
  lowBalanceThreshold: dec(raw.lowBalanceThreshold),
  isLowBalance: raw.isLowBalance === true,
  updatedAt: text(raw.updatedAt),
});

export const adaptBonusWallet = (raw: Record<string, unknown>): BonusWallet => ({
  balance: dec(raw.balance),
  currency: str(raw.currency, 'USD').toUpperCase(),
  totalEarnings: dec(raw.totalEarnings),
  totalReferralEarnings: dec(raw.totalReferralEarnings),
  totalPartnerEarnings: dec(raw.totalPartnerEarnings),
  totalRevenueShare: dec(raw.totalRevenueShare),
  totalBonusRewards: dec(raw.totalBonusRewards),
});

/** A manual (proof-of-payment) top-up of the Main Wallet. */
export interface MainManualDepositRequest {
  amount: string;
  currency: string;
  /** A fixed rail's code, or a custom rail's label. */
  method: string;
  txReference: string;
  senderName?: string;
  senderUpiId?: string;
  senderBankAccount?: string;
  screenshot: string;
  screenshotMimeType: string;
}

/**
 * A cash-out from the Main or Bonus wallet. Named by saved, VERIFIED method
 * id, exactly like a trading-account withdrawal — the server enforces the
 * same rule on all three endpoints, through the same gate.
 */
export interface UserWalletWithdrawRequest {
  amount: string;
  withdrawalMethodId: string;
}

export const mainWalletApi = {
  async get(): Promise<MainWallet> {
    return adaptMainWallet(obj(await get<unknown>(ENDPOINTS.mainWallet, {}, 'mainWallet.get')));
  },

  async history(limit = 100): Promise<WalletTxn[]> {
    const body = await get<unknown>(ENDPOINTS.mainWalletHistory, { params: { limit } }, 'mainWallet.history');
    return rowsOf(body).map(adaptTxn);
  },

  /** Instant top-up from one of the trader's REAL trading accounts. */
  async transferIn(req: { amount: string; sourceAccountId: string }): Promise<void> {
    await post<void>(`${ENDPOINTS.mainWallet}/deposit`, req, {}, 'mainWallet.deposit');
  },

  /** A manual top-up: recorded PENDING until an admin matches the proof. */
  async manualDeposit(req: MainManualDepositRequest): Promise<void> {
    await post<void>(`${ENDPOINTS.mainWallet}/manual-deposit`, req, {}, 'mainWallet.manualDeposit');
  },

  async withdraw(req: UserWalletWithdrawRequest): Promise<void> {
    await post<void>(`${ENDPOINTS.mainWallet}/withdraw`, req, {}, 'mainWallet.withdraw');
  },

  async setAutoRenew(enabled: boolean): Promise<void> {
    await post<void>(`${ENDPOINTS.mainWallet}/auto-renew`, { enabled }, {}, 'mainWallet.autoRenew');
  },
};

export const bonusWalletApi = {
  async get(): Promise<BonusWallet> {
    return adaptBonusWallet(obj(await get<unknown>(ENDPOINTS.bonusWallet, {}, 'bonusWallet.get')));
  },

  async history(limit = 100): Promise<WalletTxn[]> {
    const body = await get<unknown>(`${ENDPOINTS.bonusWallet}/history`, { params: { limit } }, 'bonusWallet.history');
    return rowsOf(body).map(adaptTxn);
  },

  async withdraw(req: UserWalletWithdrawRequest): Promise<void> {
    await post<void>(`${ENDPOINTS.bonusWallet}/withdraw`, req, {}, 'bonusWallet.withdraw');
  },
};

/* ── Account Overview ──────────────────────────────────────────────── */

export type PerfRange = '1w' | '1m' | '1y';

export interface SeriesBucket {
  label: string;
  netProfit: number;
  /** Running cumulative net profit — the server's "equity" proxy. */
  equity: number;
}

/**
 * Everything the Overview dashboard reads besides the wallet itself. Each
 * figure is null when its endpoint failed — the web shows "—" or its fallback
 * for a missing figure rather than a zero that reads as a real one.
 */
export interface OverviewFigures {
  /** The dashboard's lifetime win rate, as a percentage. */
  winRate: number | null;
  totalTradesLive: number | null;
  /** The server's summary over every closed trade. */
  closed: { totalTrades: number | null; wins: number; losses: number } | null;
  /** Net realised P&L over the last 7 / 30 / 365 days. */
  net: { week: number | null; month: number | null; year: number | null };
}

const settled = <T,>(r: PromiseSettledResult<T>): T | null => (r.status === 'fulfilled' ? r.value : null);

export const overviewApi = {
  async figures(): Promise<OverviewFigures> {
    // (The partner figures — /api/partner/volume-dashboard — went with the
    // Partner / IB program, which is switched off on the server.)
    const [dashboard, closed, week, month, year] = await Promise.allSettled([
      get<unknown>(ENDPOINTS.dashboard, {}, 'overview.dashboard'),
      get<unknown>(ENDPOINTS.positionsHistory, { params: { limit: 6 } }, 'overview.closed'),
      get<unknown>(ENDPOINTS.lifetimeStats, { params: { days: 7 } }, 'overview.week'),
      get<unknown>(ENDPOINTS.lifetimeStats, { params: { days: 30 } }, 'overview.month'),
      get<unknown>(ENDPOINTS.lifetimeStats, { params: { days: 365 } }, 'overview.year'),
    ]);

    const d = obj(settled(dashboard));
    const summary = settled(closed) === null ? null : obj(obj(settled(closed)).summary);
    const netOf = (r: PromiseSettledResult<unknown>): number | null => {
      const v = settled(r);
      return v === null ? null : numOrNull(obj(v).netProfit);
    };

    return {
      winRate: numOrNull(obj(d.pnl).winRate),
      totalTradesLive: numOrNull(obj(d.trades).totalLive),
      closed: summary === null || Object.keys(summary).length === 0
        ? null
        : {
          totalTrades: numOrNull(summary.totalTrades),
          wins: numOrNull(summary.wins) ?? 0,
          losses: numOrNull(summary.losses) ?? 0,
        },
      net: { week: netOf(week), month: netOf(month), year: netOf(year) },
    };
  },

  async series(range: PerfRange): Promise<SeriesBucket[]> {
    const body = obj(await get<unknown>(ENDPOINTS.monthlySeries, { params: { range } }, 'overview.series'));
    const buckets = Array.isArray(body.buckets) ? (body.buckets as unknown[]) : [];
    return buckets.map((b) => {
      const raw = obj(b);
      return {
        label: str(raw.label),
        netProfit: numOrNull(raw.netProfit) ?? 0,
        equity: numOrNull(raw.equity) ?? 0,
      };
    });
  },
};
