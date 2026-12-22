import { create } from 'zustand';

import { patch, post } from '@/api/client';
import { usdInrRate } from '@/api/fx.api';
import { plansApi } from '@/api/account.extra.api';
import { tradingApi } from '@/api/trading.api';
import {
  bonusWalletApi,
  mainWalletApi,
  type MainManualDepositRequest,
  type UserWalletWithdrawRequest,
} from '@/api/userWallets.api';
import {
  walletApi,
  type ConvertRequest,
  type CreateDepositRequest,
  type CreateWithdrawalMethodRequest,
  type CreateWithdrawalRequest,
  type TransferRequest,
  type TransferToUserRequest,
} from '@/api/wallet.api';
import { ENDPOINTS } from '@/constants/env';
import type { MySubscription } from '@/types/account';
import type { NormalisedError } from '@/types/api';
import type { Position } from '@/types/trading';
import type {
  BonusWallet,
  DepositRequest,
  LedgerEntry,
  MainWallet,
  PaymentRail,
  RazorpayOrder,
  WalletBalance,
  WalletTxn,
  WithdrawalMethod,
  WithdrawalRequest,
} from '@/types/wallet';
import { isNormalisedError, normaliseError } from '@/utils/errors';
import type { NewAccountPayload } from '@/utils/funds';

import { useAccountStore } from './accountStore';

/**
 * The Funds hub — everything the web Wallet page loads, for EVERY account at
 * once, the way the web reads it: all balances, the last 100 ledger rows,
 * every deposit and withdrawal, the payout methods, the payment rails, the
 * open positions (for equity), and the Main and Bonus wallets.
 *
 * Reads are best-effort and independent: a trader opening Funds to check a
 * balance must not be shown an error screen because the deposit-instructions
 * setting happens to be unreadable. Each slice keeps whatever it last had.
 *
 * WRITES are the opposite. Every one of them REJECTS, so the form that called
 * it stays open with the amount still typed in — a swallowed failure here
 * would tell someone their money is on its way when nothing was recorded.
 * On success the hub reloads, because a deposit on a practice account and
 * every transfer move a balance at once.
 */
interface WalletState {
  balances: WalletBalance[];
  ledger: LedgerEntry[];
  deposits: DepositRequest[];
  withdrawals: WithdrawalRequest[];
  methods: WithdrawalMethod[];
  rails: PaymentRail[];
  /** Open platform positions on every account — for equity and P&L. */
  positions: Position[];
  main: MainWallet | null;
  bonus: BonusWallet | null;
  /** USD→INR, from the same endpoint the web converts with. */
  fxRate: number;

  mainHistory: WalletTxn[];
  bonusHistory: WalletTxn[];
  subscription: MySubscription | null;

  /** False until the first load answered — "none yet" and "not asked yet" differ. */
  loaded: boolean;
  methodsLoaded: boolean;
  railsLoaded: boolean;
  loading: boolean;
  refreshing: boolean;
  submitting: boolean;
  /** Set only when the BALANCES failed — the one slice this hub exists for. */
  error: NormalisedError | null;

  /**
   * `refresh` drives the pull-to-refresh spinner; `silent` sets no flag at
   * all — the reload after a write, which should not look like a pull.
   */
  load: (options?: { refresh?: boolean; silent?: boolean }) => Promise<void>;
  loadMain: () => Promise<void>;
  loadBonus: () => Promise<void>;
  loadMethods: () => Promise<void>;
  /** Just the open positions — the Overview's P&L between full loads. */
  refreshPositions: () => Promise<void>;

  submitDeposit: (req: CreateDepositRequest) => Promise<DepositRequest>;
  startRazorpay: (req: { accountId: string; currency: string; amount: string }) => Promise<RazorpayOrder>;
  verifyRazorpay: (req: { orderId: string; paymentId: string; signature: string }) => Promise<void>;
  submitWithdrawal: (req: CreateWithdrawalRequest) => Promise<WithdrawalRequest>;
  convert: (req: ConvertRequest) => Promise<void>;
  transfer: (req: TransferRequest) => Promise<void>;
  transferToUser: (req: TransferToUserRequest) => Promise<void>;
  addWithdrawalMethod: (req: CreateWithdrawalMethodRequest) => Promise<WithdrawalMethod>;
  removeWithdrawalMethod: (methodId: string) => Promise<void>;
  mainTransferIn: (req: { amount: string; sourceAccountId: string }) => Promise<void>;
  mainManualDeposit: (req: MainManualDepositRequest) => Promise<void>;
  mainWithdraw: (req: UserWalletWithdrawRequest) => Promise<void>;
  bonusWithdraw: (req: UserWalletWithdrawRequest) => Promise<void>;
  setAutoRenew: (enabled: boolean) => Promise<void>;
  renameAccount: (accountId: string, nickname: string) => Promise<void>;
  createAccount: (payload: NewAccountPayload) => Promise<void>;

  clearError: () => void;
  reset: () => void;
}

const EMPTY = {
  balances: [] as WalletBalance[],
  ledger: [] as LedgerEntry[],
  deposits: [] as DepositRequest[],
  withdrawals: [] as WithdrawalRequest[],
  methods: [] as WithdrawalMethod[],
  rails: [] as PaymentRail[],
  positions: [] as Position[],
  main: null as MainWallet | null,
  bonus: null as BonusWallet | null,
  fxRate: 0,
  mainHistory: [] as WalletTxn[],
  bonusHistory: [] as WalletTxn[],
  subscription: null as MySubscription | null,
  loaded: false,
  methodsLoaded: false,
  railsLoaded: false,
  loading: false,
  refreshing: false,
  submitting: false,
  error: null as NormalisedError | null,
};

/** Newest first, and tolerant of a row whose timestamp did not parse. */
const byNewest = <T extends { createdAt: string }>(rows: T[]): T[] =>
  [...rows].sort((a, b) => {
    const ta = new Date(a.createdAt).getTime();
    const tb = new Date(b.createdAt).getTime();
    return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
  });

const take = <T,>(r: PromiseSettledResult<T>, fallback: T): T =>
  (r.status === 'fulfilled' ? r.value : fallback);

const normalise = (error: unknown, context: string): NormalisedError =>
  (isNormalisedError(error) ? error : normaliseError(error, context));

export const useWalletStore = create<WalletState>((set, get) => {
  /**
   * One write: flag it, run it, reload what it moved, and rethrow a failure
   * as a sentence the form can show.
   */
  const write = async <T,>(context: string, run: () => Promise<T>, after?: () => void): Promise<T> => {
    set({ submitting: true });
    try {
      const result = await run();
      set({ submitting: false });
      void get().load({ silent: true });
      after?.();
      return result;
    } catch (error) {
      set({ submitting: false });
      throw normalise(error, context);
    }
  };

  return {
    ...EMPTY,

    async load(options = {}) {
      if (options.refresh) set({ refreshing: true });
      else if (!options.silent) set({ loading: !get().loaded });

      // allSettled, not all: independent reads, and one of them failing is not
      // a reason to blank the others. The deposit-instructions setting in
      // particular is admin-configured and may simply not be set yet.
      const [balances, ledger, deposits, withdrawals, methods, rails, positions, main, bonus, fx] =
        await Promise.allSettled([
          walletApi.balances(),
          walletApi.ledger(undefined, 100),
          walletApi.deposits(),
          walletApi.withdrawals(),
          walletApi.withdrawalMethods(),
          walletApi.paymentRails(),
          tradingApi.positions(),
          mainWalletApi.get(),
          bonusWalletApi.get(),
          usdInrRate(),
        ]);

      const prev = get();
      set({
        balances: take(balances, prev.balances),
        ledger: byNewest(take(ledger, prev.ledger)),
        deposits: byNewest(take(deposits, prev.deposits)),
        withdrawals: byNewest(take(withdrawals, prev.withdrawals)),
        methods: take(methods, prev.methods),
        methodsLoaded: prev.methodsLoaded || methods.status === 'fulfilled',
        rails: take(rails, prev.rails),
        railsLoaded: prev.railsLoaded || rails.status === 'fulfilled',
        positions: take(positions, prev.positions).filter((p) => p.status === 'OPEN' || !p.status),
        main: take(main, prev.main),
        bonus: take(bonus, prev.bonus),
        fxRate: take(fx, prev.fxRate),
        loaded: true,
        loading: false,
        refreshing: false,
        error: balances.status === 'rejected' ? normalise(balances.reason, 'wallet.load') : null,
      });
    },

    async loadMain() {
      const [main, history, subscription] = await Promise.allSettled([
        mainWalletApi.get(),
        mainWalletApi.history(100),
        plansApi.mine(),
      ]);
      const prev = get();
      set({
        main: take(main, prev.main),
        mainHistory: take(history, prev.mainHistory),
        subscription: take(subscription, prev.subscription),
      });
    },

    async loadBonus() {
      const [bonus, history] = await Promise.allSettled([bonusWalletApi.get(), bonusWalletApi.history(100)]);
      const prev = get();
      set({ bonus: take(bonus, prev.bonus), bonusHistory: take(history, prev.bonusHistory) });
    },

    async loadMethods() {
      try {
        const methods = await walletApi.withdrawalMethods();
        set({ methods, methodsLoaded: true });
      } catch {
        // Keep what was there — a picker that empties on a blip reads as
        // "your verified methods are gone".
        set({ methodsLoaded: true });
      }
    },

    async refreshPositions() {
      try {
        const positions = await tradingApi.positions();
        set({ positions: positions.filter((p) => p.status === 'OPEN' || !p.status) });
      } catch {
        // The last figures stand; a missed poll is not worth a banner.
      }
    },

    submitDeposit: (req) => write('wallet.createDeposit', () => walletApi.createDeposit(req)),

    // Opening the order records a PENDING deposit server-side, so the lists
    // reload afterwards like any other write.
    startRazorpay: (req) => write('wallet.razorpayOrder', () => walletApi.razorpayOrder(req)),

    verifyRazorpay: (req) => write('wallet.razorpayVerify', () => walletApi.razorpayVerify(req)),

    submitWithdrawal: (req) => write('wallet.createWithdrawal', () => walletApi.createWithdrawal(req)),

    convert: (req) => write('wallet.convert', () => walletApi.convert(req)),

    transfer: (req) =>
      write('wallet.transfer', () => walletApi.transfer(req), () => {
        void get().loadMain();
        void get().loadBonus();
      }),

    transferToUser: (req) =>
      write('wallet.transferToUser', () => walletApi.transferToUser(req), () => void get().loadMain()),

    /**
     * Register a destination. It is added to the list as what the server just
     * created — PENDING, not usable — and the list is re-read after.
     */
    addWithdrawalMethod: (req) =>
      write('wallet.createWithdrawalMethod', async () => {
        const created = await walletApi.createWithdrawalMethod(req);
        set((s) => ({ methods: [created, ...s.methods.filter((m) => m.id !== created.id)] }));
        return created;
      }),

    removeWithdrawalMethod: (methodId) =>
      write('wallet.removeWithdrawalMethod', async () => {
        await walletApi.removeWithdrawalMethod(methodId);
        // Dropped rather than marked ARCHIVED: the server stops returning it,
        // and a row that cannot be chosen has no place in a picker.
        set((s) => ({ methods: s.methods.filter((m) => m.id !== methodId) }));
      }),

    mainTransferIn: (req) =>
      write('mainWallet.deposit', () => mainWalletApi.transferIn(req), () => void get().loadMain()),

    mainManualDeposit: (req) =>
      write('mainWallet.manualDeposit', () => mainWalletApi.manualDeposit(req), () => void get().loadMain()),

    mainWithdraw: (req) =>
      write('mainWallet.withdraw', () => mainWalletApi.withdraw(req), () => void get().loadMain()),

    bonusWithdraw: (req) =>
      write('bonusWallet.withdraw', () => bonusWalletApi.withdraw(req), () => void get().loadBonus()),

    setAutoRenew: (enabled) =>
      write('mainWallet.autoRenew', () => mainWalletApi.setAutoRenew(enabled), () => void get().loadMain()),

    renameAccount: (accountId, nickname) =>
      write(
        'account.rename',
        () => patch<void>(`${ENDPOINTS.accounts}/${encodeURIComponent(accountId)}`, { nickname }, {}, 'account.rename'),
        () => void useAccountStore.getState().loadAccounts(),
      ),

    createAccount: (payload) =>
      write(
        'account.create',
        () => post<void>(ENDPOINTS.accounts, payload, {}, 'account.create'),
        () => void useAccountStore.getState().loadAccounts(),
      ),

    clearError() {
      set({ error: null });
    },

    reset() {
      set({ ...EMPTY });
    },
  };
});
