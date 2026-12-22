/**
 * The Funds hub's rules — transaction history, date ranges, the deposit and
 * withdraw wizards, transfers, the Main and Bonus wallets, the overview and
 * opening an account.
 *
 * Each figure the hub shows is pinned here on fixed inputs. Where the rule is
 * really the SERVER's — the payment details' field names, which payout rails
 * are open, the transfer fee and limits, the statuses a request can carry, the
 * body a new account is created from — the relevant slice is read out of
 * backend/src (and, where it is a pure function, run) so a change on either
 * side fails here instead of on a phone.
 */
import fs from 'fs';
import path from 'path';

import * as client from '@/api/client';
import { DEFAULT_RAILS, walletApi } from '@/api/wallet.api';
import type { AccountPlan, TradingAccount } from '@/types/trading';
import type { PaymentRail, WalletBalance, WalletTxn } from '@/types/wallet';
import * as mobileRange from '@/utils/dateRange';
import {
  ALL_STATUSES,
  DEPOSIT_CURRENCIES,
  DEPOSIT_STEPS,
  LEVERAGE_LADDER,
  PROOF_MAX_DATA_URL,
  TRANSFER_CURRENCIES,
  TX_REFERENCE_MIN,
  TYPE_CATEGORIES,
  UNLIMITED_LEVERAGE,
  WITHDRAW_CURRENCIES,
  WITHDRAW_METHODS,
  WITHDRAW_STEPS,
  accountFreeIn,
  addMethodReady,
  buildHistoryRows,
  depositMethods,
  depositPresets,
  filterBonusTxns,
  fmtAccType,
  fundsTotals,
  mainDepositMethods,
  moneyFlows,
  newAccountPayload,
  openPayoutTypes,
  peerQuote,
  planCountdown,
  reasonLabel,
  type PayoutType,
} from '@/utils/funds';

const ROOT = path.join(__dirname, '../../..');
/** LF only, so a CRLF checkout slices the same as this one. */
const readLf = (p: string): string => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const backend = (p: string): string => readLf(path.join(ROOT, 'backend/src', p));
const mobile = (p: string): string => readLf(path.join(__dirname, '..', p));

/** The text from `start` up to (not including) `end`, or a loud failure. */
const between = (src: string, start: string, end: string, from = 0): string => {
  const a = src.indexOf(start, from);
  if (a < 0) throw new Error(`slice start moved: ${start}`);
  const b = src.indexOf(end, a + start.length);
  if (b < 0) throw new Error(`slice end moved: ${end}`);
  return src.slice(a, b);
};

// eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func
const lift = <T,>(params: string[], body: string): ((...args: unknown[]) => T) => new Function(...params, body) as (...args: unknown[]) => T;

/** A backend CommonJS module, run as shipped; its own requires answer `{}`. */
const backendModule = <T,>(p: string): T => {
  const mod = { exports: {} as unknown };
  lift<void>(['module', 'exports', 'require'], backend(p))(mod, mod.exports, () => ({}));
  return mod.exports as T;
};

/** The values of one `enum: [...]` that follows `anchor` in `src`. */
const enumAfter = (src: string, anchor: string): string[] => {
  const block = between(src, anchor, '],', 0);
  return [...block.slice(block.indexOf('enum: [')).matchAll(/'([A-Z_]+)'/g)].map((m) => m[1] as string);
};

afterEach(() => {
  jest.restoreAllMocks();
});

/* ══ Transaction history ═══════════════════════════════════════════════ */

describe('transaction history', () => {
  const RAW_DEPOSITS = [
    { _id: 'd1aaaaaaaaaaaa', accountId: 'acc1', method: 'UPI', senderUpiId: 'ravi@okhdfc', amount: '5000', currency: 'INR', status: 'PENDING', createdAt: '2026-09-20T10:00:00Z' },
    { _id: 'd2bbbbbbbbbbbb', accountId: 'acc1', method: 'BANK', amount: '100', currency: 'USD', status: 'CONFIRMED', note: 'Salary top-up', createdAt: '2026-09-21T10:00:00Z' },
    { _id: 'd3cccccccccccc', accountId: 'acc2', method: 'Wise transfer', amount: '50', currency: 'USD', status: 'REJECTED', createdAt: '2026-09-22T10:00:00Z' },
    { _id: 'd4dddddddddddd', accountId: 'acc2', amount: '10', currency: 'USD', status: 'CONFIRMED', createdAt: '2026-09-22T11:00:00Z' },
  ];
  const RAW_WITHDRAWALS = [
    { _id: 'w1eeeeeeeeeeee', accountId: 'acc1', method: 'UPI', upiId: 'ravi@okhdfc', amount: '800', currency: 'INR', status: 'COMPLETED', createdAt: '2026-09-23T10:00:00Z' },
    { _id: 'w2ffffffffffff', accountId: 'acc1', method: 'CRYPTO', destination: 'TRC20 TXyz…abcd (verified)', amount: '25', currency: 'USD', status: 'PENDING', createdAt: '2026-09-24T10:00:00Z' },
    { _id: 'w3gggggggggggg', accountId: 'acc2', method: 'BANK', amount: '600', currency: 'INR', status: 'PROCESSING', createdAt: '2026-09-24T12:00:00Z' },
  ];
  const RAW_LEDGER = [
    { _id: 'l1', accountId: 'acc1', type: 'TRADE_OPEN', amount: '-3.2', currency: 'USD', note: 'Margin for EURUSD', createdAt: '2026-09-25T10:00:00Z' },
    { _id: 'l2', accountId: 'acc1', type: 'TRADE_CLOSE', amount: '4.1', currency: 'USD', createdAt: '2026-09-25T11:00:00Z' },
    { _id: 'l3', accountId: 'acc1', type: 'INTERNAL_TRANSFER_OUT', amount: '-20', currency: 'USD', counterparty: { name: 'Asha Rao' }, createdAt: '2026-09-25T12:00:00Z' },
    { _id: 'l4', accountId: 'acc2', type: 'INTERNAL_TRANSFER_IN', amount: '20', currency: 'USD', createdAt: '2026-09-25T12:00:01Z' },
    { _id: 'l5', accountId: 'acc1', type: 'TRANSFER', amount: '-15', currency: 'USD', note: 'Transfer to Main Wallet', createdAt: '2026-09-26T10:00:00Z' },
    { _id: 'l6', accountId: 'acc1', type: 'FEE', amount: '-0.5', currency: 'USD', createdAt: '2026-09-26T11:00:00Z' },
    { _id: 'l7', accountId: 'acc1', type: 'ADJUSTMENT', amount: '2', currency: 'USD', note: 'Referral commission for June', createdAt: '2026-09-26T12:00:00Z' },
    { _id: 'l8', accountId: 'acc1', type: 'ADJUSTMENT', amount: '5', currency: 'USD', note: 'Welcome bonus', createdAt: '2026-09-26T13:00:00Z' },
    { _id: 'l9', accountId: 'acc1', type: 'DEPOSIT', amount: '100', currency: 'USD', createdAt: '2026-09-21T10:00:01Z' },
    { _id: 'l10', accountId: 'acc1', type: 'WITHDRAWAL', amount: '-800', currency: 'INR', createdAt: '2026-09-23T10:00:01Z' },
    { _id: 'l11', accountId: 'acc1', type: 'CONVERSION', amount: '12', currency: 'INR', createdAt: '2026-09-27T10:00:00Z' },
  ];

  const mobileRows = async (): Promise<ReturnType<typeof buildHistoryRows>> => {
    jest.spyOn(client, 'get').mockImplementation(async (url: string) => {
      if (url.includes('deposits')) return RAW_DEPOSITS as never;
      if (url.includes('withdrawals')) return RAW_WITHDRAWALS as never;
      return RAW_LEDGER as never;
    });
    const [d, w, l] = await Promise.all([walletApi.deposits(), walletApi.withdrawals(), walletApi.ledger()]);
    return buildHistoryRows(d, w, l);
  };

  const FIELDS = ['amount', 'currency', 'status', 'type', 'method', 'receivedFrom', 'destination', 'description', 'accountId', 'category'] as const;

  it('every row reads as pinned, newest first', async () => {
    const ours = (await mobileRows()).map((r) => [r.kind, r.id, ...FIELDS.map((f) => r[f])]);
    expect(ours).toEqual([
      ['ledger', 'l11', 12, 'INR', 'COMPLETED', 'Conversion', 'System', '-', '-', 'Conversion', 'acc1', 'Others'],
      ['ledger', 'l8', 5, 'USD', 'COMPLETED', 'Adjustment', 'System', 'System', 'Main Wallet', 'Welcome bonus', 'acc1', 'Bonus'],
      ['ledger', 'l7', 2, 'USD', 'COMPLETED', 'Adjustment', 'System', 'System', 'Main Wallet', 'Referral commission for June', 'acc1', 'Referral Commission Earned'],
      ['ledger', 'l6', -0.5, 'USD', 'COMPLETED', 'Fee', 'System', '-', 'System', 'Fee', 'acc1', 'Fee'],
      ['ledger', 'l5', -15, 'USD', 'COMPLETED', 'Internal Transfer', 'Internal', 'Main Wallet', 'Wallet', 'Transfer to Main Wallet', 'acc1', 'Transfer - Internal'],
      ['ledger', 'l4', 20, 'USD', 'COMPLETED', 'Transfer Received', 'Internal', 'User Wallet', 'Main Wallet', 'Transfer Received', 'acc2', 'Transfer - External'],
      ['ledger', 'l3', -20, 'USD', 'COMPLETED', 'Transfer Sent', 'Internal', 'Main Wallet', 'Asha Rao', 'Transfer Sent', 'acc1', 'Transfer - External'],
      ['ledger', 'l2', 4.1, 'USD', 'COMPLETED', 'Trade Close', 'System', 'Trading Account', 'Main Wallet', 'Trade Close', 'acc1', 'Trade Close'],
      ['ledger', 'l1', -3.2, 'USD', 'COMPLETED', 'Trade Open', 'System', 'Main Wallet', 'Trading Account', 'Margin for EURUSD', 'acc1', 'Trade Open'],
      ['withdrawal', 'w3gggggggggggg', -600, 'INR', 'PROCESSING', 'Withdrawal', 'Bank Transfer', 'Main Wallet', 'Bank Account', 'Withdrawal via Bank Transfer', 'acc2', 'Withdrawal'],
      ['withdrawal', 'w2ffffffffffff', -25, 'USD', 'PENDING', 'Withdrawal', 'Crypto', 'Main Wallet', 'TRC20 TXyz…abcd (verified)', 'Withdrawal via Crypto', 'acc1', 'Withdrawal'],
      ['withdrawal', 'w1eeeeeeeeeeee', -800, 'INR', 'COMPLETED', 'Withdrawal', 'UPI', 'Main Wallet', 'UPI ID\nravi@okhdfc', 'Withdrawal via UPI', 'acc1', 'Withdrawal'],
      ['deposit', 'd4dddddddddddd', 10, 'USD', 'CONFIRMED', 'Deposit', 'System', 'External', 'Main Wallet', 'Deposit via System', 'acc2', 'Deposit'],
      ['deposit', 'd3cccccccccccc', 50, 'USD', 'REJECTED', 'Deposit', 'Wise transfer', 'External', 'Main Wallet', 'Deposit via Wise transfer', 'acc2', 'Deposit'],
      ['deposit', 'd2bbbbbbbbbbbb', 100, 'USD', 'CONFIRMED', 'Deposit', 'Bank Transfer', 'Bank Account', 'Main Wallet', 'Salary top-up', 'acc1', 'Deposit'],
      ['deposit', 'd1aaaaaaaaaaaa', 5000, 'INR', 'PENDING', 'Deposit', 'UPI', 'UPI ID\nravi@okhdfc', 'Main Wallet', 'Deposit via UPI', 'acc1', 'Deposit'],
    ]);
  });

  it('drops the ledger postings that duplicate a deposit or a withdrawal', async () => {
    const ours = await mobileRows();
    expect(ours.some((r) => r.id === 'l9' || r.id === 'l10')).toBe(false);
  });

  it('reads the server’s field and ledger-type names', () => {
    const models = backend('models/index.js');
    // The sender's UPI on a deposit, the destination UPI on a withdrawal.
    expect(models).toMatch(/^\s+senderUpiId: String,/m);
    expect(models).toMatch(/^\s+upiId: String,/m);
    const types = between(backend('config/constants.js'), 'WALLET_TX_TYPE: {', '},');
    for (const t of ['DEPOSIT', 'WITHDRAWAL', 'TRADE_OPEN', 'TRADE_CLOSE', 'FEE', 'ADJUSTMENT', 'TRANSFER', 'INTERNAL_TRANSFER_OUT', 'INTERNAL_TRANSFER_IN']) {
      expect(types).toMatch(new RegExp(`\\b${t}:\\s+'${t}'`));
    }
  });

  it('offers the type categories in a fixed order', () => {
    expect([...TYPE_CATEGORIES]).toEqual([
      'Deposit', 'Withdrawal', 'Transfer - Internal', 'Transfer - External', 'Transfer - Wallet to Account',
      'Transfer - Account to Wallet', 'Transfer - Wallet to Wallet', 'Trade Open', 'Trade Close', 'Fee', 'Commission',
      'Charge', 'Investment', 'Bonus', 'Referral Commission Earned', 'Referral Deposit Bonus', 'Others',
    ]);
  });

  it('filters by every status a deposit or a withdrawal can carry on the server, and no other', () => {
    const models = backend('models/index.js');
    const deposit = enumAfter(models, "senderUpiId: String,");
    const withdrawal = enumAfter(models, "cryptoNetwork: String,");
    expect(deposit).toEqual(['PENDING', 'CONFIRMED', 'REJECTED', 'CANCELLED']);
    expect([...ALL_STATUSES].sort()).toEqual([...new Set([...deposit, ...withdrawal])].sort());
  });
});

/* ══ Date ranges ═══════════════════════════════════════════════════════ */

describe('date ranges', () => {
  const DAY = 86_400_000;
  const now = new Date(2026, 8, 28, 12, 0, 0);
  const DAYS_AGO = [0.2, 0.9, 1.5, 6.5, 7.5, 29.5, 31, 89.5, 95, 180, 200, 370, 800];
  const at = (daysAgo: number): string => new Date(now.getTime() - daysAgo * DAY).toISOString();

  it('every preset keeps whole calendar days back from today', () => {
    const kept = (r: string): number[] => DAYS_AGO.filter((d) => mobileRange.matchesDateRange(at(d), r, undefined, now));
    expect(kept('today')).toEqual([0.2]);
    expect(kept('yesterday')).toEqual([0.9, 1.5]);
    expect(kept('7d')).toEqual([0.2, 0.9, 1.5, 6.5]);
    expect(kept('30d')).toEqual([0.2, 0.9, 1.5, 6.5, 7.5, 29.5]);
    expect(kept('90d')).toEqual([0.2, 0.9, 1.5, 6.5, 7.5, 29.5, 31, 89.5]);
    expect(kept('3m')).toEqual([0.2, 0.9, 1.5, 6.5, 7.5, 29.5, 31, 89.5]);
    expect(kept('6m')).toEqual([0.2, 0.9, 1.5, 6.5, 7.5, 29.5, 31, 89.5, 95, 180]);
    expect(kept('1y')).toEqual([0.2, 0.9, 1.5, 6.5, 7.5, 29.5, 31, 89.5, 95, 180, 200]);
    expect(kept('all')).toEqual(DAYS_AGO);
  });

  it('a custom range includes the whole of its last day — the same days the server’s exports include', () => {
    const { dateRangeFilter } = backendModule<{
      dateRangeFilter: (from: string, to: string) => { $gte?: Date; $lt?: Date } | null;
    }>('utils/dateRange.js');
    const day = new Date(now.getTime() - 3 * DAY);
    const iso = mobileRange.toDateInput(day);
    const late = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 23, 59, 0).toISOString();
    expect(mobileRange.inCustomRange(late, iso, iso)).toBe(true);
    const server = dateRangeFilter(iso, iso)!;
    for (const v of [late, ...DAYS_AGO.map(at)]) {
      const t = new Date(v).getTime();
      const serverKeeps = t >= server.$gte!.getTime() && t < server.$lt!.getTime();
      expect({ v, keep: mobileRange.matchesDateRange(v, 'custom', { from: iso, to: iso }) }).toEqual({ v, keep: serverKeeps });
    }
  });
});

/* ══ Deposit ═══════════════════════════════════════════════════════════ */

describe('the deposit wizard', () => {
  it('offers the built-in methods with their minimums, Razorpay last', () => {
    expect(depositMethods(DEFAULT_RAILS).map(({ id, label, sub, min }) => ({ id, label, sub, min }))).toEqual([
      { id: 'UPI', label: 'UPI', sub: 'Instant · Free', min: 100 },
      { id: 'BANK', label: 'Bank Transfer', sub: 'NEFT / IMPS · 1-3 hrs', min: 100 },
      { id: 'CRYPTO', label: 'Crypto (USDT)', sub: 'TRC20 · ~5 min', min: 500 },
      { id: 'SKRILL', label: 'Skrill', sub: 'Instant · Free', min: 100 },
      { id: 'NETELLER', label: 'Neteller', sub: 'Instant · Free', min: 100 },
      { id: 'RAZORPAY', label: 'Razorpay', sub: 'UPI / Card · Instant', min: 100 },
    ]);
  });

  it('has five steps, per-currency presets and four currencies', () => {
    expect(DEPOSIT_STEPS.map((s) => s.label)).toEqual(['Account', 'Payment Method', 'Amount', 'Upload Proof', 'Confirmation']);
    expect(depositPresets('INR')).toEqual([100, 500, 1000, 5000, 10000]);
    expect(depositPresets('USD')).toEqual([10, 50, 100, 500, 1000]);
    expect([...DEPOSIT_CURRENCIES]).toEqual(['INR', 'USD', 'USDT', 'BTC']);
  });

  it('"Pay to these details" reads the fields the server stores for each rail, and shows only the filled ones', async () => {
    const payDetails = {
      UPI: { upiId: 'desk@hdfc', payeeName: 'Trading Desk', note: 'Pay only from your own UPI' },
      BANK: { accountName: 'Trading Desk Pvt Ltd', accountNumber: '5566778899', ifsc: 'HDFC0001234', bankName: '' },
      CRYPTO: { address: 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE', network: 'TRC20' },
      SKRILL: { email: 'pay@desk.example' },
      NETELLER: { email: '' },
      custom: [{ id: 'c1', label: 'Wise', fields: [{ label: 'IBAN', value: 'GB33BUKB20201555555555', copy: true }, { label: 'Ref', value: 'Your UID', copy: false }] }],
    };
    // systemSettings' default 'deposit.paymentDetails' — the record the admin edits.
    const defaults = between(backend('services/systemSettings.service.js'), "'deposit.paymentDetails': {", '\n  },');
    const serverKeys = Object.fromEntries(
      [...defaults.matchAll(/^\s+(\w+):\s+\{([^}]*)\}/gm)].map((m) => [m[1] as string, [...(m[2] ?? '').matchAll(/(\w+):/g)].map((k) => k[1] as string)]),
    );
    for (const rail of ['UPI', 'BANK', 'CRYPTO', 'SKRILL', 'NETELLER'] as const) {
      for (const key of Object.keys(payDetails[rail])) expect({ rail, key, known: serverKeys[rail]?.includes(key) }).toEqual({ rail, key, known: true });
    }

    jest.spyOn(client, 'get').mockResolvedValue(payDetails as never);
    const rails = await walletApi.paymentRails();
    const byId = (id: string): PaymentRail | undefined => rails.find((r) => r.id === id);
    expect(byId('UPI')?.rows).toEqual([
      { label: 'UPI ID', value: 'desk@hdfc', copy: true },
      { label: 'Beneficiary', value: 'Trading Desk', copy: false },
    ]);
    expect(byId('BANK')?.rows).toEqual([
      { label: 'Beneficiary', value: 'Trading Desk Pvt Ltd', copy: false },
      { label: 'Bank A/C', value: '5566778899', copy: true },
      { label: 'IFSC', value: 'HDFC0001234', copy: true },
    ]);
    expect(byId('CRYPTO')?.rows).toEqual([
      { label: 'Address', value: 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE', copy: true },
      { label: 'Network', value: 'TRC20', copy: false },
    ]);
    expect(byId('SKRILL')?.rows).toEqual([{ label: 'Email', value: 'pay@desk.example', copy: true }]);
    expect(byId('NETELLER')?.rows).toEqual([]);
    expect(byId('Wise')?.rows).toEqual([
      { label: 'IBAN', value: 'GB33BUKB20201555555555', copy: true },
      { label: 'Ref', value: 'Your UID', copy: false },
    ]);
  });

  it('the proof rules are the server\'s: a reference of four or more, a data URL under ~700 KB', () => {
    const controller = backend('controllers/walletController.js');
    expect(controller).toContain("String(txReference).trim().length < 4");
    expect(TX_REFERENCE_MIN).toBe(4);
    expect(controller).toContain('screenshot.length > 700 * 1024');
    expect(PROOF_MAX_DATA_URL).toBe(700 * 1024);
  });
});

/* ══ Withdraw ══════════════════════════════════════════════════════════ */

describe('the withdraw wizard', () => {
  it('offers the three built-in payout rails with their minimums, five steps and three currencies', () => {
    expect(WITHDRAW_METHODS.map(({ id, label, sub, min }) => ({ id, label, sub, min }))).toEqual([
      { id: 'UPI', label: 'UPI', sub: 'Instant · Free', min: 500 },
      { id: 'BANK', label: 'Bank Transfer', sub: 'NEFT / IMPS · 1-24 hrs', min: 500 },
      { id: 'CRYPTO', label: 'Crypto Wallet', sub: 'USDT / BTC / ETH · ~5min', min: 1000 },
    ]);
    expect(WITHDRAW_STEPS.map((s) => s.label)).toEqual(['Account', 'Method', 'Amount', 'Destination', 'Confirmation']);
    expect([...WITHDRAW_CURRENCIES]).toEqual(['INR', 'USD', 'USDT']);
  });

  it('"Available to Withdraw" is every wallet\'s free part on the account, converted', () => {
    const balances: WalletBalance[] = [
      { accountId: 'a1', currency: 'USD', balance: '120', locked: '20', free: '100' },
      { accountId: 'a1', currency: 'INR', balance: '8300', locked: '0', free: '8300' },
      { accountId: 'a1', currency: 'EUR', balance: '5', locked: '9', free: '-4' },
      { accountId: 'a2', currency: 'USD', balance: '999', locked: '0', free: '999' },
    ];
    const cases: [string, number, number][] = [
      ['INR', 83, 16600],
      ['INR', 95.5, 17850],
      ['USD', 83, 200],
      ['USD', 95.5, 186.9109947643979],
      ['USDT', 83, 8400],
      ['USDT', 95.5, 8400],
    ];
    for (const [currency, rate, free] of cases) {
      expect(accountFreeIn(balances, 'a1', currency, rate)).toBeCloseTo(free, 9);
    }
  });

  it('a payout rail is open exactly when the server would let a destination be added on it', async () => {
    // utils/paymentMethods withdrawalOffered — what withdrawalMethodController enforces.
    expect(backend('controllers/withdrawalMethodController.js')).toContain('if (!rails.withdrawalOffered(rail.id, rail.cfg)) {');
    const { withdrawalOffered } = backendModule<{ withdrawalOffered: (id: string, cfg: unknown) => boolean }>('utils/paymentMethods.js');
    const serverOpen = (payDetails: Record<string, unknown> | null): string[] =>
      ['UPI', 'BANK', 'CRYPTO'].filter((id) => withdrawalOffered(id, payDetails?.[id]));
    const cases: [Record<string, unknown>, PayoutType[]][] = [
      [{}, ['UPI', 'BANK', 'CRYPTO']],
      [{ BANK: { withdrawalEnabled: false } }, ['UPI', 'CRYPTO']],
      [{ UPI: { withdrawalEnabled: false }, BANK: { withdrawalEnabled: false } }, ['CRYPTO']],
      [{ UPI: { withdrawalEnabled: false }, BANK: { withdrawalEnabled: false }, CRYPTO: { withdrawalEnabled: false } }, []],
      [{ CRYPTO: { enabled: false } }, ['UPI', 'BANK']],
      [{ CRYPTO: { enabled: false, withdrawalEnabled: true } }, ['UPI', 'BANK', 'CRYPTO']],
      [{ UPI: { withdrawalFields: [{ key: 'upi_id', label: 'UPI ID' }] } }, ['UPI', 'BANK', 'CRYPTO']],
    ];
    for (const [payDetails, open] of cases) {
      jest.spyOn(client, 'get').mockResolvedValue(payDetails as never);
      const rails = await walletApi.paymentRails();
      expect({ payDetails, open: openPayoutTypes(rails) }).toEqual({ payDetails, open });
      expect({ payDetails, open: serverOpen(payDetails) }).toEqual({ payDetails, open });
      jest.restoreAllMocks();
    }
    // Nothing loaded at all reads as every rail open — as the server reads no record.
    expect(openPayoutTypes([])).toEqual(['UPI', 'BANK', 'CRYPTO']);
    expect(serverOpen(null)).toEqual(['UPI', 'BANK', 'CRYPTO']);
  });

  it('a registered destination passes the app\'s check exactly when it passes the server\'s', () => {
    const src = backend('controllers/withdrawalMethodController.js');
    const fn = /function _validateShape\(type, b\) \{[\s\S]*?\n\}/.exec(src)?.[0];
    expect(fn).toBeDefined();
    class AppError extends Error {}
    const validate = lift<(type: string, b: Record<string, string>) => unknown>(['AppError'], `return ${fn}`)(AppError);
    const accepts = (type: string, b: Record<string, string>): boolean => {
      try {
        validate(type, b);
        return true;
      } catch {
        return false;
      }
    };
    const cases: [PayoutType, Record<string, string>][] = [
      ['BANK', { accountHolderName: 'A Trader', accountNumber: '123456789', ifsc: 'HDFC0001234' }],
      ['BANK', { accountHolderName: 'A Trader', accountNumber: '12345', ifsc: 'HDFC0001234' }],
      ['BANK', { accountHolderName: '', accountNumber: '123456789', ifsc: 'HDFC0001234' }],
      ['BANK', { accountHolderName: 'A', accountNumber: '123456789', ifsc: 'HDFC1001234' }],
      ['UPI', { upiId: 'ravi@okhdfc' }],
      ['UPI', { upiId: 'ravi@1' }],
      ['UPI', { upiId: 'r@ok' }],
      ['CRYPTO', { network: 'TRC20', walletAddress: 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE' }],
      ['CRYPTO', { network: '', walletAddress: 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE' }],
      ['CRYPTO', { network: 'ERC20', walletAddress: 'short' }],
    ];
    for (const [type, b] of cases) {
      expect({ type, b, ready: addMethodReady(type, b) }).toEqual({ type, b, ready: accepts(type, b) });
    }
  });
});

/* ══ Transfers ═════════════════════════════════════════════════════════ */

describe('transfers', () => {
  it('the peer-to-peer fee, total and limits are the server\'s arithmetic', () => {
    // userTransferService.transferToUser: a min or max of 0 is no limit; the
    // fee is a percentage of the amount, charged on top to the sender.
    const service = backend('services/userTransferService.js');
    expect(service).toContain('if (min.gt(0) && amt.lt(min)) {');
    expect(service).toContain('if (max.gt(0) && amt.gt(max)) {');
    expect(service).toContain('const fee = feePct.gt(0) ? amt.mul(feePct).div(100) : D(0);');
    expect(service).toContain('const senderTotal = amt.plus(fee);');

    const quote = (amount: number, min: number, max: number, feePercent: number, free: number): Record<string, unknown> => {
      const q = peerQuote(amount, { enabled: true, min, max, feePercent }, free);
      return { fee: q.fee, total: q.total, over: q.overBudget, low: q.belowMin, high: q.aboveMax };
    };
    expect(quote(100, 0, 0, 0, 150)).toEqual({ fee: 0, total: 100, over: false, low: false, high: false });
    expect(quote(100, 10, 500, 1.5, 101.5)).toEqual({ fee: 1.5, total: 101.5, over: false, low: false, high: false });
    expect(quote(100, 10, 500, 1.5, 101.4)).toEqual({ fee: 1.5, total: 101.5, over: true, low: false, high: false });
    expect(quote(5, 10, 500, 0, 150)).toEqual({ fee: 0, total: 5, over: false, low: true, high: false });
    expect(quote(600, 10, 500, 0, 1000)).toEqual({ fee: 0, total: 600, over: false, low: false, high: true });
  });

  it('offers four currencies', () => {
    expect([...TRANSFER_CURRENCIES]).toEqual(['USD', 'EUR', 'GBP', 'INR']);
  });

  it('the Main and Bonus wallets are the server\'s own sentinels', () => {
    const controller = backend('controllers/walletController.js');
    expect(controller).toContain("String(fromAccountId) === 'subscription'");
    expect(controller).toContain("String(fromAccountId) === 'bonus'");
  });
});

/* ══ Main and Bonus wallets ════════════════════════════════════════════ */

describe('the Main and Bonus wallets', () => {
  it('Main Wallet add-funds methods and minimums, the trading account last', () => {
    expect(mainDepositMethods(DEFAULT_RAILS).map(({ id, label, sub, min, kind }) => ({ id, label, sub, min, kind }))).toEqual([
      { id: 'UPI', label: 'UPI', sub: 'Instant · Free', min: 100, kind: 'manual' },
      { id: 'BANK', label: 'Bank Transfer', sub: 'NEFT / IMPS · 1-3 hrs', min: 100, kind: 'manual' },
      { id: 'CRYPTO', label: 'Crypto (USDT)', sub: 'TRC20 · ~5 min', min: 10, kind: 'manual' },
      { id: 'SKRILL', label: 'Skrill', sub: 'Instant', min: 10, kind: 'manual' },
      { id: 'NETELLER', label: 'Neteller', sub: 'Instant', min: 10, kind: 'manual' },
      { id: 'TRADING', label: 'Trading account', sub: 'Instant transfer', min: 1, kind: 'instant' },
    ]);
  });

  it('every Bonus Wallet reason the server records reads as words', () => {
    const reasons = enumAfter(backend('models/BonusWallet.js'), 'reason: {');
    expect(reasons.length).toBeGreaterThan(10);
    for (const r of reasons) expect({ r, label: reasonLabel(r) }).toEqual({ r, label: expect.not.stringContaining('_') });
    expect(Object.fromEntries(reasons.slice(0, 5).map((r) => [r, reasonLabel(r)]))).toEqual({
      REFERRAL_COMMISSION: 'Referral Commission',
      PARTNER_COMMISSION: 'Partner Commission',
      REVENUE_SHARE: 'Revenue Share',
      BONUS_REWARD: 'Bonus Reward',
      DEPOSIT: 'Deposit',
    });
    expect(reasonLabel('TRANSFER_IN')).toBe('Internal Transfer In');
    expect(reasonLabel('TRANSFER_OUT')).toBe('Internal Transfer Out');
    expect(reasonLabel('ADMIN_CREDIT')).toBe('Admin Credit');
    expect(reasonLabel('ADMIN_DEBIT')).toBe('Admin Debit');
    expect(reasonLabel('COPY_PERFORMANCE_FEE')).toBe('COPY PERFORMANCE FEE');
  });

  it('Bonus Wallet filters: search (note and label), type, status, direction and whole days', () => {
    const txns: WalletTxn[] = [
      { id: 'b1', transactionType: 'CREDIT', reason: 'REFERRAL_COMMISSION', note: 'From USR100245', planCode: null, billingCycle: null, amount: '5', balanceAfter: '5', status: 'SUCCESS', createdAt: '2026-09-01T10:00:00Z' },
      { id: 'b2', transactionType: 'DEBIT', reason: 'TRANSFER_OUT', note: 'Transfer to Main Wallet', planCode: null, billingCycle: null, amount: '2', balanceAfter: '3', status: 'SUCCESS', createdAt: '2026-09-10T10:00:00Z' },
      { id: 'b3', transactionType: 'CREDIT', reason: 'PARTNER_COMMISSION', note: null, planCode: null, billingCycle: null, amount: '9', balanceAfter: '12', status: 'PENDING', createdAt: '2026-09-20T10:00:00Z' },
    ];
    const none = { q: '', type: '', status: '', dir: '', from: '', to: '' };
    const ids = (f: Partial<typeof none>): string[] => filterBonusTxns(txns, { ...none, ...f }).map((t) => t.id);
    expect(ids({})).toEqual(['b1', 'b2', 'b3']);
    expect(ids({ q: 'usr1002' })).toEqual(['b1']);
    expect(ids({ type: 'TRANSFER_OUT' })).toEqual(['b2']);
    expect(ids({ status: 'PENDING' })).toEqual(['b3']);
    expect(ids({ dir: 'CREDIT' })).toEqual(['b1', 'b3']);
    expect(ids({ from: '2026-09-10', to: '2026-09-10' })).toEqual(['b2']);
    expect(ids({ q: 'partner', from: '2026-09-02' })).toEqual(['b3']);
  });

  it('the renewal countdown — including "Billing due", never "Expired", for postpaid', () => {
    const now = new Date('2026-09-28T12:00:00Z');
    const countdown = (renewsAt: string | null, renewsKind: 'expiry' | 'billing' | null): { expired: boolean; label: string } | null => {
      const c = planCountdown({ renewsAt, renewsKind }, now);
      return c && { expired: c.expired, label: c.label };
    };
    expect(countdown('2026-10-10T18:30:00Z', 'expiry')).toEqual({ expired: false, label: '12d 6h' });
    expect(countdown('2026-09-20T00:00:00Z', 'expiry')).toEqual({ expired: true, label: 'Expired' });
    expect(countdown('2026-10-01T00:00:00Z', 'billing')).toEqual({ expired: false, label: '2d 12h' });
    expect(countdown('2026-09-01T00:00:00Z', 'billing')).toEqual({ expired: false, label: 'Billing due' });
    expect(countdown(null, null)).toBeNull();
  });
});

/* ══ Overview and the hub ══════════════════════════════════════════════ */

describe('the overview', () => {
  it('money in and out: settled deposits and withdrawals, converted; in-flight withdrawals apart', () => {
    const deposits = [
      { id: 'd1', currency: 'USD', amount: '100', method: 'UPI', status: 'CONFIRMED', txReference: null, note: null, accountId: 'a', senderUpiId: null, createdAt: '' },
      { id: 'd2', currency: 'INR', amount: '8300', method: 'UPI', status: 'COMPLETED', txReference: null, note: null, accountId: 'a', senderUpiId: null, createdAt: '' },
      { id: 'd3', currency: 'USD', amount: '50', method: 'UPI', status: 'PENDING', txReference: null, note: null, accountId: 'a', senderUpiId: null, createdAt: '' },
    ];
    const withdrawals = [
      { id: 'w1', currency: 'USD', amount: '20', method: 'CRYPTO', status: 'APPROVED', accountId: 'a', destination: null, upiId: null, note: null, createdAt: '' },
      { id: 'w2', currency: 'INR', amount: '830', method: 'UPI', status: 'PROCESSING', accountId: 'a', destination: null, upiId: null, note: null, createdAt: '' },
      { id: 'w3', currency: 'USD', amount: '5', method: 'UPI', status: 'PENDING', accountId: 'a', destination: null, upiId: null, note: null, createdAt: '' },
      { id: 'w4', currency: 'USD', amount: '7', method: 'UPI', status: 'REJECTED', accountId: 'a', destination: null, upiId: null, note: null, createdAt: '' },
    ];
    const flows = moneyFlows(deposits, withdrawals, 83);
    // 100 + 8300 / 83; the pending deposit is not money in yet.
    expect(flows.totalDeposits).toBeCloseTo(200, 9);
    expect(flows.totalWithdrawals).toBeCloseTo(20, 9);
    // 830 / 83 + 5; the rejected one is gone.
    expect(flows.pendingWithdrawals).toBeCloseTo(15, 9);
  });

  it('a plan-tier live account counts toward the totals, a demo account does not', () => {
    // Only a legacy 'REAL' type counting would read a STANDARD or PRO account
    // as $0 equity.
    const accounts: TradingAccount[] = [
      { id: 'live', accountNumber: '100', accountType: 'STANDARD', baseCurrency: 'USD', leverage: 100, isActive: true, isTradingEnabled: true },
      { id: 'demo', accountNumber: '200', accountType: 'DEMO', baseCurrency: 'USD', leverage: 999999, isActive: true, isTradingEnabled: true },
    ];
    const balances: WalletBalance[] = [
      { accountId: 'live', currency: 'USD', balance: '1000', locked: '100', free: '900' },
      { accountId: 'demo', currency: 'USD', balance: '100000', locked: '0', free: '100000' },
    ];
    const t = fundsTotals(balances, accounts, [], 83);
    expect({ balance: t.balance, locked: t.locked, free: t.free, marginLevel: t.marginLevel }).toEqual({
      balance: 1000,
      locked: 100,
      free: 900,
      marginLevel: 1000,
    });
  });

  it('the hub nav, item for item', () => {
    const hub = mobile('screens/funds/FundsScreen.tsx');
    const ours = [...between(hub, 'const NAV_ITEMS', '];').matchAll(/id: '([\w-]+)', label: '([^']+)'/g)].map((m) => [m[1], m[2]]);
    expect(ours).toEqual([
      ['details', 'Account Details'],
      ['overview', 'Account Overview'],
      ['grow', 'Deposit Funds'],
      ['withdraw', 'Withdraw Funds'],
      ['withdrawal-methods', 'Withdrawal Methods'],
      ['transfer', 'Internal Transfer'],
      ['subscription', 'Main Wallet'],
      ['bonus', 'Bonus Wallet'],
      ['history', 'Transaction History'],
    ]);
  });
});

/* ══ A new account ═════════════════════════════════════════════════════ */

describe('opening an account', () => {
  const USER_CTRL = backend('controllers/userController.js');
  const plan = { code: 'STANDARD', name: 'Standard', maxLeverage: 100 } as Pick<AccountPlan, 'code' | 'name' | 'maxLeverage'>;
  const uncapped = { code: 'PRO', name: 'Pro', maxLeverage: null } as Pick<AccountPlan, 'code' | 'name' | 'maxLeverage'>;

  it('posts only fields the server reads: the plan, leverage clamped to it, a demo seeded within the cap', () => {
    const accepted = /const \{ ([\w, ]+) \} = req\.body;/.exec(between(USER_CTRL, 'const createAccount', 'TradingAccount.create('))?.[1]?.split(', ');
    expect(accepted).toEqual(['accountType', 'baseCurrency', 'leverage', 'mode', 'nickname', 'initialBalance']);
    const cases = [
      { plan, mode: 'REAL' as const, nickname: '', baseCurrency: 'USD', leverage: 50 },
      { plan, mode: 'REAL' as const, nickname: '  My FX  ', baseCurrency: 'INR', leverage: 0 },
      { plan, mode: 'DEMO' as const, nickname: '', baseCurrency: 'USD', leverage: 50 },
      { plan: uncapped, mode: 'REAL' as const, nickname: 'Scalping', baseCurrency: 'EUR', leverage: 0 },
    ];
    const sent = cases.map((c) => newAccountPayload(c));
    expect(sent).toEqual([
      { accountType: 'STANDARD', baseCurrency: 'USD', leverage: 50, nickname: 'Standard' },
      { accountType: 'STANDARD', baseCurrency: 'INR', leverage: 100, nickname: 'My FX' },
      { accountType: 'DEMO', baseCurrency: 'USD', leverage: 999999, nickname: 'Standard Practice', initialBalance: 100000 },
      { accountType: 'PRO', baseCurrency: 'EUR', leverage: 999999, nickname: 'Scalping' },
    ]);
    for (const body of sent) for (const key of Object.keys(body)) expect(accepted).toContain(key);
    const cap = Number(/const DEMO_SEED_CAP = (\d+);/.exec(USER_CTRL)?.[1]);
    expect(sent[2]!.initialBalance).toBeLessThanOrEqual(cap);
  });

  it('the leverage ladder, and "unlimited" is the server\'s own sentinel', () => {
    expect([...LEVERAGE_LADDER]).toEqual([1, 2, 5, 10, 20, 50, 100, 200, 400, 500, 600, 800, 1000, 2000]);
    expect(USER_CTRL).toContain(`const UNLIMITED = ${UNLIMITED_LEVERAGE};`);
  });

  it('labels a tier', () => {
    const cases: [string | null, string][] = [
      ['STANDARD', 'Standard'],
      ['PRO_IC', 'Pro IC'],
      ['free', 'Free'],
      ['', '—'],
      [null, '—'],
      ['DEMO', 'Demo'],
      ['CUSTOM_IC', 'Custom IC'],
    ];
    for (const [t, label] of cases) expect({ t, label: fmtAccType(t) }).toEqual({ t, label });
  });
});

/* ══ The fallback rate ═════════════════════════════════════════════════ */

describe('the last-resort USD→INR rate', () => {
  it('lives in one place — no other file writes a rate of its own', () => {
    for (const f of ['api/fx.api.ts', 'utils/funds.ts', 'utils/walletTotals.ts']) {
      expect({ f, own: /(COLD_START_RATE|FALLBACK_USD_INR|DEFAULT_USD_INR)\s*=\s*\d/.test(mobile(f)) }).toEqual({ f, own: false });
      expect(mobile(f)).toContain("from '@/services/fxMemory'");
    }
  });
});
