jest.mock(
  '@react-native-async-storage/async-storage',
  () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

import * as accountExtra from '@/api/account.extra.api';
import * as client from '@/api/client';
import * as fx from '@/api/fx.api';
import { tradingApi } from '@/api/trading.api';
import { bonusWalletApi, mainWalletApi } from '@/api/userWallets.api';
import { walletApi } from '@/api/wallet.api';
import { useAccountStore } from '@/store/accountStore';
import { useWalletStore } from '@/store/walletStore';
import type { WalletBalance } from '@/types/wallet';
import { isNormalisedError } from '@/utils/errors';

/**
 * The Funds hub's store.
 *
 * Reads are independent — one endpoint failing must not blank the rest, and
 * only a failure of the BALANCES (the one thing the screen exists for) is
 * reported. Writes are the opposite: every one rejects, so the form that
 * called it stays open with what was typed, and a success reloads the hub
 * because money has moved.
 */

const BAL: WalletBalance = { accountId: 'a1', currency: 'USD', balance: '100', locked: '10', free: '90' };

const stubReads = (): Record<string, jest.SpyInstance> => ({
  balances: jest.spyOn(walletApi, 'balances').mockResolvedValue([BAL]),
  ledger: jest.spyOn(walletApi, 'ledger').mockResolvedValue([]),
  deposits: jest.spyOn(walletApi, 'deposits').mockResolvedValue([]),
  withdrawals: jest.spyOn(walletApi, 'withdrawals').mockResolvedValue([]),
  methods: jest.spyOn(walletApi, 'withdrawalMethods').mockResolvedValue([]),
  rails: jest.spyOn(walletApi, 'paymentRails').mockResolvedValue([]),
  positions: jest.spyOn(tradingApi, 'positions').mockResolvedValue([]),
  main: jest.spyOn(mainWalletApi, 'get').mockResolvedValue({
    balance: '50', currency: 'USD', autoRenew: true, gracePeriodDays: 3, lowBalanceThreshold: '0', isLowBalance: false, updatedAt: null,
  }),
  bonus: jest.spyOn(bonusWalletApi, 'get').mockResolvedValue({
    balance: '7', currency: 'USD', totalEarnings: '9', totalReferralEarnings: '9', totalPartnerEarnings: '0', totalRevenueShare: '0', totalBonusRewards: '0',
  }),
  fx: jest.spyOn(fx, 'usdInrRate').mockResolvedValue(95.5),
  // What a transfer reloads besides the hub — stubbed so no test reaches the network.
  mainHistory: jest.spyOn(mainWalletApi, 'history').mockResolvedValue([]),
  bonusHistory: jest.spyOn(bonusWalletApi, 'history').mockResolvedValue([]),
  subscription: jest.spyOn(accountExtra.plansApi, 'mine').mockResolvedValue({
    planCode: 'FREE', planName: 'Free', status: null, renewsAt: null, renewsKind: null, billingCycle: null,
    cancelAtPeriodEnd: false, walletBalance: null, walletCurrency: 'USD', autoRenew: false, isLowBalance: false,
  }),
});

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  useWalletStore.getState().reset();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('loading the hub', () => {
  it('reads every account at once, as the web page does', async () => {
    const spies = stubReads();
    await useWalletStore.getState().load();
    // No account filter on balances; the last 100 ledger rows.
    expect(spies.balances?.mock.calls[0]).toEqual([]);
    expect(spies.ledger?.mock.calls[0]).toEqual([undefined, 100]);
    const s = useWalletStore.getState();
    expect(s.balances).toEqual([BAL]);
    expect(s.main?.balance).toBe('50');
    expect(s.bonus?.balance).toBe('7');
    expect(s.fxRate).toBe(95.5);
    expect(s.loaded).toBe(true);
    expect(s.error).toBeNull();
  });

  it('one failed slice keeps what it had and does not raise an error', async () => {
    stubReads();
    await useWalletStore.getState().load();
    jest.spyOn(mainWalletApi, 'get').mockRejectedValue(new Error('down'));
    jest.spyOn(walletApi, 'paymentRails').mockRejectedValue(new Error('down'));
    await useWalletStore.getState().load({ refresh: true });
    const s = useWalletStore.getState();
    expect(s.main?.balance).toBe('50');
    expect(s.error).toBeNull();
  });

  it('a failure of the balances IS reported — and the last good balances stay on screen', async () => {
    stubReads();
    await useWalletStore.getState().load();
    jest.spyOn(walletApi, 'balances').mockRejectedValue(new Error('boom'));
    await useWalletStore.getState().load({ refresh: true });
    const s = useWalletStore.getState();
    expect(s.balances).toEqual([BAL]);
    expect(s.error).not.toBeNull();
  });
});

describe('writes', () => {
  it('reject with a normalised error, so the form stays open', async () => {
    stubReads();
    jest.spyOn(walletApi, 'createWithdrawal').mockRejectedValue({
      isAxiosError: true,
      response: { status: 400, data: { success: false, error: { message: 'Select a saved, verified withdrawal method.', code: 'WITHDRAWAL_METHOD_REQUIRED' } } },
    });
    let caught: unknown = null;
    try {
      await useWalletStore.getState().submitWithdrawal({ accountId: 'a1', currency: 'USD', amount: '5', method: 'CRYPTO', withdrawalMethodId: '' });
    } catch (e) {
      caught = e;
    }
    expect(isNormalisedError(caught)).toBe(true);
    expect(useWalletStore.getState().submitting).toBe(false);
  });

  it('reload the hub on success — the money has moved', async () => {
    const spies = stubReads();
    jest.spyOn(walletApi, 'transfer').mockResolvedValue(undefined);
    await useWalletStore.getState().transfer({ fromAccountId: 'a1', toAccountId: 'subscription', currency: 'USD', amount: '5' });
    await flush();
    expect(spies.balances).toHaveBeenCalled();
    // A transfer can touch the Main or Bonus wallet, so their pages reload too.
    expect(spies.main).toHaveBeenCalled();
  });

  it('a new payout method is listed at once as PENDING, and a removed one leaves the picker', async () => {
    stubReads();
    jest.spyOn(walletApi, 'createWithdrawalMethod').mockResolvedValue({
      id: 'wm9', type: 'UPI', status: 'PENDING', label: 'ra***@okhdfc', masked: 'ra***@okhdfc', rejectionReason: null, createdAt: null,
    });
    await useWalletStore.getState().addWithdrawalMethod({ type: 'UPI', upiId: 'ravi@okhdfc' });
    expect(useWalletStore.getState().methods.map((m) => [m.id, m.status])).toEqual([['wm9', 'PENDING']]);

    jest.spyOn(walletApi, 'removeWithdrawalMethod').mockResolvedValue(undefined);
    await useWalletStore.getState().removeWithdrawalMethod('wm9');
    expect(useWalletStore.getState().methods).toEqual([]);
  });

  it('renaming an account PATCHes it and reloads the account list', async () => {
    stubReads();
    const patch = jest.spyOn(client, 'patch').mockResolvedValue(undefined as never);
    const reload = jest.fn().mockResolvedValue([]);
    useAccountStore.setState({ loadAccounts: reload });
    await useWalletStore.getState().renameAccount('a1', 'Scalping');
    expect(patch.mock.calls[0]?.slice(0, 2)).toEqual(['/api/user/accounts/a1', { nickname: 'Scalping' }]);
    expect(reload).toHaveBeenCalled();
  });

  it('the Main Wallet page reads the wallet, its history and the subscription together', async () => {
    stubReads();
    jest.spyOn(accountExtra.plansApi, 'mine').mockRejectedValue(new Error('no plan'));
    await useWalletStore.getState().loadMain();
    const s = useWalletStore.getState();
    expect(s.main?.balance).toBe('50');
    // No subscription answer is no subscription shown — not a crash.
    expect(s.subscription).toBeNull();
  });
});

describe('sign-out', () => {
  it('reset clears the money AND the "loaded" flag', async () => {
    stubReads();
    await useWalletStore.getState().load();
    useWalletStore.getState().reset();
    const s = useWalletStore.getState();
    expect([s.balances, s.main, s.bonus, s.loaded, s.fxRate]).toEqual([[], null, null, false, 0]);
  });
});
