import { create } from 'zustand';

import { accountApi } from '@/api/account.api';
import type { NormalisedError } from '@/types/api';
import type { AccountBalance, AccountPlan, TradingAccount } from '@/types/trading';
import { isNormalisedError, normaliseError } from '@/utils/errors';

import type { SyncStatus } from './positionsStore';

/**
 * Accounts and their money.
 *
 * ── BACKEND IS THE SOURCE OF TRUTH (spec 11, 23) ──────────────────────
 * Balance, equity, used margin, free margin and margin level are all
 * SERVER-PRODUCED. This store holds them; it does not derive them.
 *
 * The app deliberately keeps `balance`, `floatingPnl`, `equity`,
 * `usedMargin` and `freeMargin` as five distinct stored fields rather than
 * computing four of them from one. If the server's equity disagrees with
 * balance + floating, the server is right and the difference is real —
 * swap, commission, a credit adjustment, a currency conversion the client
 * cannot see. Recomputing would paper over exactly the discrepancy a
 * trader most needs to notice.
 * ──────────────────────────────────────────────────────────────────────
 */
interface AccountState {
  accounts: TradingAccount[];
  /**
   * The admin's account tiers, keyed by the code an account carries.
   *
   * Presentation only — the name, badge and labels behind a raw
   * `accountType`. Nothing here decides anything: fees, leverage caps and
   * deposit minimums are enforced server-side, and a stale or missing tier
   * must therefore degrade to showing the code, never to blocking a screen.
   */
  plans: Record<string, AccountPlan>;
  selectedId: string | null;
  balance: AccountBalance | null;
  status: SyncStatus;
  error: NormalisedError | null;

  loadAccounts: () => Promise<TradingAccount[]>;
  select: (accountId: string) => void;
  refreshBalance: (options?: { silent?: boolean }) => Promise<void>;
  markStale: () => void;
  reset: () => void;
}

export const useAccountStore = create<AccountState>((set, get) => ({
  accounts: [],
  plans: {},
  selectedId: null,
  balance: null,
  status: 'idle',
  error: null,

  async loadAccounts() {
    try {
      // The tiers ride along, and they ride along QUIETLY. They are labels;
      // an account list that refused to render because the admin's tier
      // catalogue was briefly unreadable would be a screen lost to cosmetics.
      const [accounts, plans] = await Promise.all([
        accountApi.listAccounts(),
        accountApi.accountPlans().catch(() => null),
      ]);
      const current = get().selectedId;
      const stillValid = current && accounts.some((a) => a.id === current);
      set({
        accounts,
        // Kept from the last good load when this one failed, rather than
        // blanked back to raw codes.
        ...(plans ? { plans: Object.fromEntries(plans.map((p) => [p.code, p])) } : {}),
        selectedId: stillValid ? current : (accounts[0]?.id ?? null),
        error: null,
      });
      return accounts;
    } catch (error) {
      const normalised = isNormalisedError(error)
        ? error
        : normaliseError(error, 'account.loadAccounts');
      set({ error: normalised });
      return get().accounts;
    }
  },

  select(accountId) {
    if (get().selectedId === accountId) return;
    // Clearing the balance here is correct — these figures belong to the
    // PREVIOUS account, and showing them under a new one would be worse
    // than showing a placeholder for a moment.
    set({ selectedId: accountId, balance: null, status: 'idle' });
  },

  async refreshBalance(options = {}) {
    const accountId = get().selectedId;
    if (!accountId) return;

    const hasExisting = get().balance !== null;
    if (!options.silent) {
      set({ status: hasExisting ? 'reconciling' : 'loading' });
    }

    try {
      // The account's own base currency decides what its wallets roll up INTO.
      // Without it a multi-currency account would be totalled in whichever
      // wallet happened to come first.
      const baseCurrency = get().accounts.find((a) => a.id === accountId)?.baseCurrency;
      const balance = await accountApi.balance(accountId, baseCurrency);
      set({ balance, status: 'live', error: null });
    } catch (error) {
      const normalised = isNormalisedError(error)
        ? error
        : normaliseError(error, 'account.refreshBalance');
      // Last known figures stay on screen, marked stale.
      set({ status: hasExisting ? 'stale' : 'idle', error: normalised });
    }
  },

  markStale() {
    const { status } = get();
    if (status === 'live' || status === 'reconciling') set({ status: 'stale' });
  },

  reset() {
    // Tiers go too: they are the admin catalogue as the PREVIOUS user was
    // entitled to see it, and reset exists so nothing of theirs survives.
    set({ accounts: [], plans: {}, selectedId: null, balance: null, status: 'idle', error: null });
  },
}));

// ── Selectors ────────────────────────────────────────────────────────

export const selectSelectedAccount = (s: AccountState): TradingAccount | null =>
  s.accounts.find((a) => a.id === s.selectedId) ?? null;

export const selectAccountId = (s: AccountState): string | null => s.selectedId;
export const selectBalance = (s: AccountState): AccountBalance | null => s.balance;
export const selectAccountStatus = (s: AccountState): SyncStatus => s.status;

export const selectCurrency = (s: AccountState): string =>
  s.balance?.currency ?? s.accounts.find((a) => a.id === s.selectedId)?.baseCurrency ?? 'USD';

export const selectLeverage = (s: AccountState): number =>
  s.accounts.find((a) => a.id === s.selectedId)?.leverage ?? 100;

export const selectPlans = (s: AccountState): Record<string, AccountPlan> => s.plans;

/** The tier an account belongs to, or null while the catalogue is unread. */
export const planFor = (
  plans: Record<string, AccountPlan>,
  account: TradingAccount | null,
): AccountPlan | null =>
  (account ? plans[String(account.accountType).toUpperCase()] ?? null : null);

/**
 * What to call an account on screen.
 *
 * The trader's own nickname wins — they chose it. Otherwise the admin's tier
 * name, and only then the raw code, which is what every one of these places
 * used to show: "STANDARD" where the web said whatever the admin had typed.
 * The code is kept as the last resort rather than dropped, because a label
 * that disappears when a catalogue is unreadable is worse than a blunt one.
 */
export const accountLabel = (
  account: TradingAccount | null,
  plans: Record<string, AccountPlan>,
): string => {
  if (!account) return 'No account';
  return account.nickname ?? planFor(plans, account)?.name ?? account.accountType;
};

/**
 * Margin level banding for the risk indicator.
 *
 * Thresholds follow the convention most brokers use for margin call and
 * stop-out. They drive COLOUR ONLY — the client never acts on them. Any
 * actual margin call is the engine's decision (spec 16).
 */
export type MarginHealth = 'safe' | 'caution' | 'warning' | 'critical' | 'none';

export const marginHealth = (marginLevel: number | null): MarginHealth => {
  if (marginLevel === null) return 'none';
  if (marginLevel >= 300) return 'safe';
  if (marginLevel >= 150) return 'caution';
  if (marginLevel >= 100) return 'warning';
  return 'critical';
};
