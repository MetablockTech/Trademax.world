/**
 * What the Funds hub sends, and where — checked against the SERVER'S source.
 *
 * Every body below is posted through the real API module with the transport
 * mocked, then compared with the names the backend controller destructures.
 * A near-miss key is not an error on the wire; the server just never reads
 * it, and the money goes wherever the default sends it. Only a test that
 * reads both sides catches that.
 */
import fs from 'fs';
import path from 'path';

import * as client from '@/api/client';
import { adaptBonusWallet, adaptMainWallet, bonusWalletApi, mainWalletApi, overviewApi } from '@/api/userWallets.api';
import { walletApi } from '@/api/wallet.api';
import { checkoutHtml } from '@/utils/razorpay';

const ROOT = path.join(__dirname, '../../..');
const read = (p: string): string => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const backend = (p: string): string => read(path.join('backend/src', p));
const code = (src: string): string =>
  src
    .split('\n')
    .filter((l) => {
      const t = l.trim();
      return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*');
    })
    .join('\n');

/** The keys a controller destructures from `req.body`, in the handler named. */
const bodyKeys = (src: string, handler: string): string[] => {
  const at = src.indexOf(`const ${handler} = asyncHandler`);
  if (at < 0) throw new Error(`handler moved: ${handler}`);
  const m = /const \{([^}]+)\} = req\.body/.exec(src.slice(at, at + 4000));
  if (!m?.[1]) throw new Error(`no body destructure in ${handler}`);
  return m[1]
    .split('\n')
    .map((l) => l.replace(/\/\/.*$/, ''))
    .join(',')
    .split(',')
    .map((k) => k.trim().split(/[\s=:]/)[0] ?? '')
    .filter(Boolean);
};

const posted = (): { url: string; body: Record<string, unknown> } => {
  const call = (client.post as unknown as jest.Mock).mock.calls[0] as [string, Record<string, unknown>];
  return { url: call[0], body: call[1] };
};

const expectReadBy = (body: Record<string, unknown>, keys: string[]): void => {
  for (const k of Object.keys(body)) {
    expect({ key: k, readByServer: keys.includes(k) }).toEqual({ key: k, readByServer: true });
  }
};

beforeEach(() => {
  jest.spyOn(client, 'post').mockResolvedValue({} as never);
});

afterEach(() => {
  jest.restoreAllMocks();
});

const WALLET = backend('controllers/walletController.js');
const GATEWAY = backend('services/paymentGateway.js');
const MAIN = backend('controllers/subscriptionWalletController.js');

describe('trading-account deposits', () => {
  it('a manual deposit carries its proof under the names the server reads', async () => {
    await walletApi.createDeposit({
      accountId: 'a1',
      currency: 'INR',
      amount: '5000',
      method: 'UPI',
      txReference: 'UTR4123456789',
      senderName: 'Ravi Kumar',
      senderUpiId: 'ravi@okhdfc',
      senderBankAccount: '1234',
      screenshot: 'data:image/jpeg;base64,AAAA',
      screenshotMimeType: 'image/jpeg',
    });
    const { url, body } = posted();
    expect(url).toBe('/api/wallet/deposits');
    expectReadBy(body, bodyKeys(WALLET, 'createDeposit'));
    expect(body.amount).toBe('5000');
  });

  it('Razorpay opens an order with the account, currency and amount the server reads', async () => {
    (client.post as unknown as jest.Mock).mockResolvedValue({ depositId: 'd1', orderId: 'order_1', amount: 500, currency: 'INR', keyId: 'rzp_live_x' });
    const order = await walletApi.razorpayOrder({ accountId: 'a1', currency: 'INR', amount: '500' });
    const { url, body } = posted();
    expect(url).toBe('/api/wallet/razorpay/order');
    expectReadBy(body, bodyKeys(WALLET, 'createRazorpayOrder'));
    expect(order).toEqual({ depositId: 'd1', orderId: 'order_1', amount: 500, currency: 'INR', keyId: 'rzp_live_x' });
  });

  it('an order with no checkout key reads as "no real gateway"', async () => {
    // The server answers `keyId: providerData?.keyId || gateway.keyId` — the
    // user's broker's gateway (Phase 4); the platform's key is the env's, and
    // with none it is undefined, which JSON drops.
    (client.post as unknown as jest.Mock).mockResolvedValue({ depositId: 'd1', orderId: 'mock_1', amount: 500, currency: 'INR' });
    expect((await walletApi.razorpayOrder({ accountId: 'a1', currency: 'INR', amount: '500' })).keyId).toBeNull();
    expect(WALLET).toContain('keyId: order.providerData?.keyId || gateway.keyId');
    expect(GATEWAY).toContain('  keyId: process.env.RAZORPAY_KEY_ID,');
    expect(GATEWAY).toMatch(/provider: 'mock',\s+keyId: undefined,/);
  });

  it('verification passes back exactly the three values the server checks', async () => {
    await walletApi.razorpayVerify({ orderId: 'order_1', paymentId: 'pay_1', signature: 'sig' });
    const { url, body } = posted();
    expect(url).toBe('/api/wallet/razorpay/verify');
    expect(Object.keys(body).sort()).toEqual(['orderId', 'paymentId', 'signature']);
    expectReadBy(body, bodyKeys(WALLET, 'verifyRazorpayPayment'));
  });
});

describe('the Razorpay mock provider', () => {
  const payment = backend('services/paymentService.js');
  const view = code(read('mobile/src/screens/funds/views/DepositView.tsx'));

  it('the server no longer approves made-up payments in production (was a known hole)', () => {
    // Mock was the default provider and the fallback whenever Razorpay keys
    // were missing — in production too — and its verifyPayment returned ok
    // for ANY ids and signature. Fixed on the server (Phase 0, 2026-10-06;
    // backend/tests/paymentMock.test.js replays it): in production a missing
    // provider is OFF, and mock never confirms. Development keeps the mock,
    // so the app's own guard below still matters there.
    expect(payment).toContain("const fallback = () => (isProduction() ? 'none' : 'mock');");
    expect(payment).toContain("provider = (process.env.PAYMENT_PROVIDER || fallback()).toLowerCase();");
    expect(payment).toContain("if (isProduction()) return { ok: false, reason: 'Online payment is not configured' };");
  });

  it('so the app never verifies a checkout that did not really happen', () => {
    // A mock order — no key, or the mock provider's own `mock_…` id — opens
    // no checkout, so there is nothing to verify.
    const guard = view.indexOf("if (!order.keyId || order.orderId.startsWith('mock_'))");
    const open = view.indexOf('setCheckout(order)');
    expect(guard).toBeGreaterThan(-1);
    expect(open).toBeGreaterThan(guard);
    // The key alone is not proof: the server sends the configured key even in
    // mock mode. The id prefix is the mock provider's own.
    expect(WALLET).toContain('keyId: order.providerData?.keyId || gateway.keyId');
    expect(payment).toContain('const fakeId = `mock_${Date.now()}');
    expect(GATEWAY).toContain('const fakeId = `mock_${Date.now()}');
    // Verify is reached from the checkout's success handler and nowhere else.
    expect(view.match(/verifyRazorpay\(/g)).toHaveLength(1);
    expect(view).toContain('await verifyRazorpay(r);');
  });

  it('a declined attempt stays in Razorpay for a retry', () => {
    // Closing on `payment.failed` opened a new order — and a new PENDING
    // deposit — for every retry, so the checkout registers no such handler.
    const html = checkoutHtml({ keyId: 'rzp_live_x', orderId: 'order_1', amount: 10, currency: 'INR', description: 'x' });
    expect(html).not.toContain('payment.failed');
  });

  it('the checkout page charges in paise and cannot be broken out of', () => {
    const html = checkoutHtml({
      keyId: 'rzp_live_x',
      orderId: 'order_1',
      amount: 1234.5,
      currency: 'INR',
      description: 'Deposit to </script><script>alert(1)</script>',
    });
    expect(html).toContain('"amount":123450');
    expect(html).toContain('"order_id":"order_1"');
    expect(html).not.toContain('</script><script>alert(1)');
    expect(html).toContain("s.src='https://checkout.razorpay.com/v1/checkout.js'");
  });
});

describe('moving money', () => {
  it('the converter posts what /wallet/convert reads', async () => {
    await walletApi.convert({ accountId: 'a1', fromCurrency: 'USD', toCurrency: 'INR', amount: '10' });
    const { url, body } = posted();
    expect(url).toBe('/api/wallet/convert');
    expectReadBy(body, bodyKeys(WALLET, 'convertCurrency'));
  });

  it('a transfer between own accounts posts what /wallet/transfers reads', async () => {
    await walletApi.transfer({ fromAccountId: 'a1', toAccountId: 'subscription', currency: 'USD', amount: '25' });
    const { url, body } = posted();
    expect(url).toBe('/api/wallet/transfers');
    expectReadBy(body, bodyKeys(WALLET, 'internalTransfer'));
  });

  it('a transfer to another user names the recipient by id, as the server reads it', async () => {
    await walletApi.transferToUser({ fromAccountId: 'subscription', currency: 'USD', amount: '10', note: 'Rent', recipientUserId: 'u2' });
    const { url, body } = posted();
    expect(url).toBe('/api/wallet/transfer-user');
    expectReadBy(body, bodyKeys(WALLET, 'transferToUser'));
    // The Main Wallet is a valid source for a peer transfer, server-side.
    expect(backend('services/userTransferService.js')).toContain("const isMainFrom = String(fromAccountId) === 'subscription';");
  });

  it('recipients are searched by public User ID only', async () => {
    const get = jest.spyOn(client, 'get').mockResolvedValue([{ _id: 'u2', name: 'Asha Rao', email: 'a@x.io', userUid: 'USR100245' }] as never);
    const found = await walletApi.searchRecipients('USR1002');
    const [url, config] = get.mock.calls[0] as [string, { params: Record<string, unknown> }];
    expect(url).toBe('/api/wallet/recipients/search');
    expect(config.params).toEqual({ q: 'USR1002', limit: 8, by: 'uid' });
    expect(WALLET).toContain("{ uidOnly: by === 'uid' }");
    expect(found).toEqual([{ id: 'u2', name: 'Asha Rao', email: 'a@x.io', userUid: 'USR100245', avatarUrl: null }]);
  });

  it('transfer limits arrive as strings and are read as numbers; "disabled" stays disabled', async () => {
    jest.spyOn(client, 'get').mockResolvedValue({ enabled: false, min: '10', max: '5000', feePercent: '1.5' } as never);
    expect(await walletApi.transferSettings()).toEqual({ enabled: false, min: 10, max: 5000, feePercent: 1.5 });
  });
});

describe('the Main and Bonus wallets', () => {
  it('an instant top-up names its source account as the server reads it', async () => {
    await mainWalletApi.transferIn({ amount: '50', sourceAccountId: 'a1' });
    const { url, body } = posted();
    expect(url).toBe('/api/subscription-wallet/deposit');
    expectReadBy(body, bodyKeys(MAIN, 'deposit'));
  });

  it('a manual top-up carries its proof under the names the server reads', async () => {
    await mainWalletApi.manualDeposit({
      amount: '100',
      currency: 'USD',
      method: 'UPI',
      txReference: 'UTR99',
      senderName: 'Ravi',
      senderUpiId: 'ravi@okhdfc',
      senderBankAccount: '1234',
      screenshot: 'data:image/jpeg;base64,AAAA',
      screenshotMimeType: 'image/jpeg',
    });
    const { url, body } = posted();
    expect(url).toBe('/api/subscription-wallet/manual-deposit');
    expectReadBy(body, bodyKeys(MAIN, 'manualDeposit'));
  });

  it('both withdrawals name a saved method by id — never a destination', async () => {
    await mainWalletApi.withdraw({ amount: '20', withdrawalMethodId: 'wm1' });
    await bonusWalletApi.withdraw({ amount: '5', withdrawalMethodId: 'wm1' });
    const calls = (client.post as unknown as jest.Mock).mock.calls as [string, Record<string, unknown>][];
    expect(calls.map((c) => c[0])).toEqual(['/api/subscription-wallet/withdraw', '/api/bonus-wallet/withdraw']);
    for (const [, body] of calls) expect(Object.keys(body).sort()).toEqual(['amount', 'withdrawalMethodId']);
    // Both endpoints resolve the destination through the shared verified gate.
    expect(MAIN).toContain("require('../utils/verifiedDestination')");
    expect(backend('controllers/bonusWalletController.js')).toContain("require('../utils/verifiedDestination')");
  });

  it('auto-renew posts the one flag the server reads', async () => {
    await mainWalletApi.setAutoRenew(false);
    const { url, body } = posted();
    expect(url).toBe('/api/subscription-wallet/auto-renew');
    expect(body).toEqual({ enabled: false });
    expect(MAIN).toContain('subscriptionWalletService.setAutoRenew(req.userId, !!req.body.enabled)');
  });

  it('reads the wallets defensively', () => {
    expect(adaptMainWallet({})).toEqual({
      balance: '0', currency: 'USD', autoRenew: false, gracePeriodDays: 0, lowBalanceThreshold: '0', isLowBalance: false, updatedAt: null,
    });
    expect(adaptBonusWallet({ balance: 12.5, currency: 'usd', totalEarnings: '40' })).toMatchObject({ balance: '12.5', currency: 'USD', totalEarnings: '40', totalRevenueShare: '0' });
  });
});

describe('the overview figures', () => {
  it('one failed endpoint blanks only its own figure', async () => {
    const get = jest.spyOn(client, 'get').mockImplementation(async (url: string) => {
      if (url.includes('positions/history')) throw new Error('history down');
      if (url.includes('lifetime-stats')) return { netProfit: '12.50' } as never;
      return { pnl: { winRate: 66.7 }, trades: { totalLive: 11 } } as never;
    });
    const f = await overviewApi.figures();
    expect(f.closed).toBeNull();
    expect(f.winRate).toBe(66.7);
    expect(f.totalTradesLive).toBe(11);
    expect(f.net).toEqual({ week: 12.5, month: 12.5, year: 12.5 });
    // The Partner / IB program is off on the server — its dashboard is never asked for.
    expect(get.mock.calls.some(([url]) => String(url).includes('/api/partner'))).toBe(false);
  });

  it('reads the closed-trade summary', async () => {
    jest.spyOn(client, 'get').mockImplementation(async (url: string) => {
      if (url.includes('lifetime-stats')) return { netProfit: '12.50' } as never;
      if (url.includes('positions/history')) return { items: [], summary: { totalTrades: 9, wins: 6, losses: 3 } } as never;
      return { pnl: { winRate: 66.7 }, trades: { totalLive: 11 } } as never;
    });
    const f = await overviewApi.figures();
    expect(f.winRate).toBe(66.7);
    expect(f.closed).toEqual({ totalTrades: 9, wins: 6, losses: 3 });
    expect(f.net).toEqual({ week: 12.5, month: 12.5, year: 12.5 });
  });
});

describe('the contract with the server', () => {
  it('every route the hub calls exists', () => {
    const wallet = backend('routes/wallet.js');
    for (const r of [
      "'/balances'", "'/deposit-details'", "'/ledger'", "'/withdrawal-methods'", "'/deposits'", "'/withdrawals'",
      "'/razorpay/order'", "'/razorpay/verify'", "'/transfers'", "'/convert'", "'/recipients/search'",
      "'/transfer-user/settings'", "'/transfer-user'",
    ]) {
      expect({ r, present: wallet.includes(r) }).toEqual({ r, present: true });
    }
    const main = backend('routes/subscriptionWallet.js');
    for (const r of ["router.get('/'", "'/deposit'", "'/manual-deposit'", "'/withdraw'", "'/auto-renew'"]) {
      expect({ r, present: main.includes(r) }).toEqual({ r, present: true });
    }
    const bonus = backend('routes/bonusWallet.js');
    for (const r of ["router.get('/'", "'/history'", "'/withdraw'"]) {
      expect({ r, present: bonus.includes(r) }).toEqual({ r, present: true });
    }
    expect(backend('routes/subscription.js')).toContain("router.get('/history'");
    const user = backend('routes/user.js');
    expect(user).toContain("'/dashboard/lifetime-stats'");
    expect(user).toContain("'/dashboard/monthly-series'");
  });

  it('is mounted where the app looks for it', () => {
    const server = backend('server.js');
    for (const mount of ["'/api/wallet'", "'/api/subscription-wallet'", "'/api/bonus-wallet'", "'/api/subscriptions'", "'/api/user'"]) {
      expect({ mount, present: server.includes(`app.use(${mount}`) }).toEqual({ mount, present: true });
    }
  });
});
