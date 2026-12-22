import { ENDPOINTS } from '@/constants/env';
import type { AccountBalance, AccountPlan, TradingAccount } from '@/types/trading';
import { rollUpWallets } from '@/utils/walletTotals';
import { toNumber } from '@/utils/decimal';

import { get } from './client';
import { usdInrRate } from './fx.api';

interface RawAccount {
  _id?: string;
  id?: string;
  accountNumber: string;
  accountType: string;
  baseCurrency?: string;
  leverage?: number;
  isActive?: boolean;
  isTradingEnabled?: boolean;
  nickname?: string | null;
  planSuspendedAt?: string | null;
}

interface RawWallet {
  accountId: string;
  currency: string;
  balance: string;
  /** Margin reserved by open positions and working orders. */
  locked: string;
}

export const adaptAccount = (raw: RawAccount): TradingAccount => ({
  id: String(raw._id ?? raw.id ?? ''),
  accountNumber: raw.accountNumber,
  accountType: raw.accountType,
  baseCurrency: raw.baseCurrency ?? 'USD',
  leverage: raw.leverage ?? 100,
  isActive: raw.isActive ?? true,
  isTradingEnabled: raw.isTradingEnabled ?? true,
  nickname: raw.nickname ?? null,
  planSuspendedAt: raw.planSuspendedAt ?? null,
});

/**
 * Assembles the account figures the dashboard shows (§11).
 *
 * Note what this does NOT do: it does not invent any figure. `balance` and
 * `usedMargin` are the account's own wallet rows and `floatingPnl` is the
 * server's own position marks, passed in by the caller. The client only
 * performs the two additions the server has already defined — equity =
 * balance + floating, free = equity - used (§23).
 */
export const buildBalance = (
  accountId: string,
  wallets: readonly RawWallet[],
  floatingPnl: string,
  asOf: number,
  baseCurrency?: string,
  fxRate?: number,
): AccountBalance => {
  // Every wallet of the account, converted into its base currency — not the
  // first row that happened to match. See utils/walletTotals.
  const mine = wallets.filter((w) => String(w.accountId) === accountId);
  const currency = String(baseCurrency ?? mine[0]?.currency ?? 'USD').toUpperCase();
  const totals = rollUpWallets(mine, { accountId, baseCurrency: currency, fxRate });

  const balance = totals.balance.toFixed(2);
  const usedMargin = totals.locked.toFixed(2);
  const equity = totals.balance + toNumber(floatingPnl);
  const free = equity - totals.locked;
  const used = totals.locked;

  return {
    accountId,
    currency,
    balance,
    equity: equity.toFixed(2),
    usedMargin,
    freeMargin: free.toFixed(2),
    // Undefined rather than 100% when nothing is at risk — a margin level
    // with no margin in use is not a number, and showing one invites a
    // trader to read a meaningless ratio.
    marginLevel: used > 0 ? (equity / used) * 100 : null,
    floatingPnl,
    asOf,
  };
};

/**
 * An account tier, read defensively.
 *
 * Every field here is admin-editable without a deploy, so a missing one is
 * ordinary rather than exceptional — a plan with no badge is a plan with no
 * badge, not a broken response. Absent reads as null so the UI can leave the
 * row out instead of printing "undefined" or an invented default.
 */
const adaptAccountPlan = (raw: Record<string, unknown>): AccountPlan => {
  const str = (v: unknown): string | null =>
    (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
  const num = (v: unknown): number | null =>
    (typeof v === 'number' && Number.isFinite(v) ? v : null);

  return {
    code: String(raw.code ?? '').toUpperCase(),
    name: str(raw.name) ?? String(raw.code ?? ''),
    description: str(raw.description),
    feeDisplay: str(raw.feeDisplay),
    supportLabel: str(raw.supportLabel),
    instrumentsLabel: str(raw.instrumentsLabel),
    accessLabel: str(raw.accessLabel),
    badge: str(raw.badge),
    minDeposit: num(raw.minDeposit),
    // null is UNLIMITED here, which the model says explicitly. Coercing it to
    // 0 would read as "no leverage allowed" — the opposite.
    maxLeverage: num(raw.maxLeverage),
    isPopular: raw.isPopular === true,
    isRecommended: raw.isRecommended === true,
    sortOrder: num(raw.sortOrder) ?? 0,
  };
};

export const accountApi = {
  async listAccounts(): Promise<TradingAccount[]> {
    const rows = await get<RawAccount[]>(ENDPOINTS.accounts, {}, 'account.list');
    return (rows ?? []).map(adaptAccount);
  },

  /**
   * The account tiers the admin has published (active ones only).
   *
   * Keyed by `code`, which is what TradingAccount.accountType holds. The app
   * printed that code directly until now.
   */
  async accountPlans(): Promise<AccountPlan[]> {
    const rows = await get<Record<string, unknown>[]>(
      ENDPOINTS.accountPlans,
      {},
      'account.plans',
    );
    return (rows ?? []).map(adaptAccountPlan).filter((p) => p.code !== '');
  },

  async wallets(): Promise<RawWallet[]> {
    const rows = await get<RawWallet[]>(ENDPOINTS.wallets, {}, 'account.wallets');
    return rows ?? [];
  },

  /**
   * One authoritative snapshot of the selected account's money.
   *
   * Issued as a single call site so every screen reads the same numbers
   * from the same moment — a dashboard whose equity and margin were
   * fetched seconds apart shows a margin level that never existed.
   */
  async balance(accountId: string, baseCurrency?: string): Promise<AccountBalance> {
    // The rate is fetched beside the wallets, from the same endpoint the web
    // converts with. A hardcoded one made this client report ₹9,720 where the
    // web reported ₹9,962 for the same two wallets — both sums correct, one
    // rate invented.
    const [wallets, fxRate] = await Promise.all([this.wallets(), usdInrRate()]);
    // Floating P&L is added later, from THIS account's open positions —
    // see hooks/useAccountBalance. What comes back here is the settled-cash
    // half of the answer, and it is complete on its own when nothing is open.
    return buildBalance(accountId, wallets, '0', Date.now(), baseCurrency, fxRate);
  },
};
