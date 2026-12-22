import type { CreateWithdrawalMethodRequest } from '@/api/wallet.api';
import type { MySubscription } from '@/types/account';
import type { AccountPlan, Position, TradingAccount } from '@/types/trading';
import type {
  BonusWallet,
  DepositRequest,
  LedgerEntry,
  MainWallet,
  PaymentRail,
  TransferSettings,
  WalletBalance,
  WalletTxn,
  WithdrawalMethod,
  WithdrawalRequest,
} from '@/types/wallet';

import { isDemoAccount } from './brokerRouting';
import { matchesDateRange, inCustomRange } from './dateRange';
import { toNumber } from './decimal';
import { formatMoney } from './format';
import { usdInrOr } from '@/services/fxMemory';

/**
 * The Funds hub's rules, as plain functions — so the Funds screens stay
 * layout, and the rules can be tested without rendering anything.
 */

/* ── Basics ────────────────────────────────────────────────────────── */

/**
 * The live USD→INR rate when there is one, else the last real one this
 * device saw, else the cold start — services/fxMemory, the one place a
 * fallback rate lives.
 */
export const rateOr = (rate: number | null | undefined): number => usdInrOr(rate);

/** Account money, in USD — the web's utils/accountMoney `money`. */
export const money = (value: number | string | null | undefined): string =>
  formatMoney(toNumber(value ?? 0), 'USD');

/** `+$1,234.56` / `-$1,234.56` — where the sign is the point. */
export const signedMoney = (value: number): string => (value > 0 ? `+${money(value)}` : money(value));

/** Money in whatever currency it is recorded in. */
export const moneyIn = (value: number | string | null | undefined, currency: string): string =>
  formatMoney(toNumber(value ?? 0), currency || 'USD');

/**
 * An amount in another currency's terms: USD↔INR at the rate, anything else
 * at par — the rule every Wallet view on the web applies.
 */
export const convertAmount = (amount: number, from: string, to: string, rate: number): number => {
  const f = String(from || '').toUpperCase();
  const t = String(to || '').toUpperCase();
  if (f === t) return amount;
  if (f === 'USD' && t === 'INR') return amount * rateOr(rate);
  if (f === 'INR' && t === 'USD') return amount / rateOr(rate);
  return amount;
};

/** AccountOverview's `toUsd`: rupees are divided out, everything else already is USD. */
export const toUsd = (amount: number, currency: string | null | undefined, rate: number): number =>
  (String(currency || '').toUpperCase() === 'INR' ? amount / rateOr(rate) : amount);

/** DEMO and VIRTUAL are practice money; every other type is a live tier. */
export const isPractice = (accountType: string | null | undefined): boolean => isDemoAccount(accountType);

export const accountName = (a: Pick<TradingAccount, 'nickname' | 'accountNumber'>): string =>
  a.nickname || a.accountNumber;

/** STANDARD → Standard, PRO_IC → Pro IC — the web's fmtAccType. */
export const fmtAccType = (type: string | null | undefined): string => {
  const raw = String(type || '').toUpperCase();
  if (!raw) return '—';
  const ic = raw.endsWith('_IC');
  const base = ic ? raw.slice(0, -3) : raw;
  const label = base.charAt(0) + base.slice(1).toLowerCase();
  return ic ? `${label} IC` : label;
};

/** "Ravi Kumar" → "RK"; the web's avatar initials. */
export const initials = (name: string | null | undefined, fallback = 'T'): string => {
  const parts = String(name || '').split(/\s+/).filter(Boolean);
  const out = parts.slice(0, 2).map((p) => p.charAt(0).toUpperCase()).join('');
  return out || fallback;
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number): string => String(n).padStart(2, '0');

const parseDate = (value: string | number | Date | null | undefined): Date | null => {
  if (value === null || value === undefined || value === '') return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** "13 Jul 2026" */
export const fmtDay = (value: string | number | Date | null | undefined): string => {
  const d = parseDate(value);
  return d ? `${pad(d.getDate())} ${MONTHS[d.getMonth()]} ${d.getFullYear()}` : '—';
};

/** "13 Jul 2026, 10:09 PM" — AccountOverview's fmtDT. */
export const fmtDT = (value: string | number | Date | null | undefined): string => {
  const d = parseDate(value);
  if (!d) return '-';
  const h = d.getHours();
  return `${fmtDay(d)}, ${pad(h % 12 || 12)}:${pad(d.getMinutes())} ${h < 12 ? 'AM' : 'PM'}`;
};

/** "13 Jul 2026, 10:09:36 PM" — TransactionHistory's fmtDateTime. */
export const fmtTxnDateTime = (value: string | number | Date | null | undefined): string => {
  const d = parseDate(value);
  if (!d) return '-';
  const h = d.getHours();
  return `${fmtDay(d)}, ${pad(h % 12 || 12)}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${h < 12 ? 'AM' : 'PM'}`;
};

/* ── Status pills ──────────────────────────────────────────────────── */

export type StatusTone = 'up' | 'accent' | 'warning' | 'down' | 'secondary';

/** The web's TxStatus / StatusPill colours, in theme tones. */
export const statusTone = (status: string | null | undefined): StatusTone => {
  const s = String(status || '').toUpperCase();
  if (s === 'COMPLETED' || s === 'CONFIRMED' || s === 'APPROVED' || s === 'SUCCESS' || s === 'VERIFIED') return 'up';
  if (s === 'PROCESSING') return 'accent';
  if (s === 'PENDING') return 'warning';
  if (s === 'REJECTED' || s === 'FAILED' || s === 'BLOCKED') return 'down';
  return 'secondary';
};

/** AccountOverview's TxStatus label: CONFIRMED reads "Success", the rest capitalised. */
export const statusLabel = (status: string | null | undefined): string => {
  const s = String(status || '').toUpperCase();
  if (!s) return 'Unknown';
  if (s === 'CONFIRMED') return 'Success';
  return s.charAt(0) + s.slice(1).toLowerCase();
};

/* ── One account's money ───────────────────────────────────────────── */

/**
 * Every wallet on an account, converted into `currency` — the balance on the
 * deposit wizard's account card.
 */
export const accountBalanceIn = (
  balances: readonly WalletBalance[],
  accountId: string,
  currency: string,
  rate: number,
): number =>
  balances
    .filter((b) => b.accountId === accountId)
    .reduce((sum, b) => sum + convertAmount(toNumber(b.balance), b.currency, currency, rate), 0);

/**
 * What can LEAVE an account, in `currency`: every wallet's free part,
 * converted — the withdraw wizard's "Available to Withdraw".
 */
export const accountFreeIn = (
  balances: readonly WalletBalance[],
  accountId: string,
  currency: string,
  rate: number,
): number =>
  balances
    .filter((b) => b.accountId === accountId)
    .reduce((sum, b) => sum + convertAmount(Math.max(0, toNumber(b.free)), b.currency, currency, rate), 0);

/** The account's OTHER wallets with free money in them — the "Also held in" chips. */
export const otherWallets = (
  balances: readonly WalletBalance[],
  accountId: string,
  currency: string,
): WalletBalance[] =>
  balances.filter((b) => b.accountId === accountId && b.currency !== currency && toNumber(b.free) > 0);

/* ── Deposit ───────────────────────────────────────────────────────── */

export const DEPOSIT_CURRENCIES = ['INR', 'USD', 'USDT', 'BTC'] as const;

export const depositPresets = (currency: string): number[] =>
  (currency === 'INR' ? [100, 500, 1000, 5000, 10000] : [10, 50, 100, 500, 1000]);

export const RAZORPAY_ID = 'RAZORPAY';

export interface DepositMethod {
  /** What is posted as `method`: a fixed rail's code, a custom rail's label, or RAZORPAY. */
  id: string;
  label: string;
  sub: string;
  /** In the units of the currency being typed, as the web compares it. */
  min: number;
  kind: 'manual' | 'instant';
  rail: PaymentRail | null;
}

/** Wallet.jsx FIXED_MANUAL. */
const FIXED_DEPOSIT: Record<string, { sub: string; min: number }> = {
  UPI: { sub: 'Instant · Free', min: 100 },
  BANK: { sub: 'NEFT / IMPS · 1-3 hrs', min: 100 },
  CRYPTO: { sub: 'TRC20 · ~5 min', min: 500 },
  SKRILL: { sub: 'Instant · Free', min: 100 },
  NETELLER: { sub: 'Instant · Free', min: 100 },
};

/**
 * The deposit wizard's methods: every rail the admin left ON, then Razorpay,
 * which is a live gateway rather than an admin-configured rail and is always
 * offered last.
 */
export const depositMethods = (rails: readonly PaymentRail[]): DepositMethod[] => [
  ...rails
    .filter((r) => r.depositEnabled)
    .map((r): DepositMethod => ({
      id: r.id,
      label: r.label,
      sub: r.custom ? 'Manual' : (FIXED_DEPOSIT[r.id]?.sub ?? 'Manual'),
      min: r.custom ? (r.min ?? 100) : (FIXED_DEPOSIT[r.id]?.min ?? 100),
      kind: 'manual',
      rail: r,
    })),
  { id: RAZORPAY_ID, label: 'Razorpay', sub: 'UPI / Card · Instant', min: 100, kind: 'instant', rail: null },
];

export type DepositStepId = 'account' | 'method' | 'amount' | 'proof' | 'confirm';

export const DEPOSIT_STEPS: readonly { id: DepositStepId; label: string }[] = [
  { id: 'account', label: 'Account' },
  { id: 'method', label: 'Payment Method' },
  { id: 'amount', label: 'Amount' },
  { id: 'proof', label: 'Upload Proof' },
  { id: 'confirm', label: 'Confirmation' },
];

/** A practice account and a Razorpay payment both skip the proof step. */
export const depositSteps = (skipProof: boolean): readonly { id: DepositStepId; label: string }[] =>
  (skipProof ? DEPOSIT_STEPS.filter((s) => s.id !== 'proof') : DEPOSIT_STEPS);

/** The account tier's own minimum deposit, in USD. 0 when the tier sets none. */
export const planMinUsd = (
  plans: Readonly<Record<string, AccountPlan>>,
  account: Pick<TradingAccount, 'accountType'> | null | undefined,
): number => {
  if (!account) return 0;
  const plan = plans[String(account.accountType).toUpperCase()] ?? plans[account.accountType];
  return Number(plan?.minDeposit ?? 0) || 0;
};

/**
 * The typed amount in USD, for the tier minimum. Rupees at the rate, USD and
 * USDT one for one; anything else (BTC) has no rate here and is left to the
 * server's own check.
 */
export const amountUsd = (amount: number, currency: string, rate: number): number | null => {
  if (currency === 'INR') return amount / rateOr(rate);
  if (currency === 'USD' || currency === 'USDT') return amount;
  return null;
};

export const belowMinDeposit = (p: { live: boolean; planMinUsd: number; amountUsd: number | null }): boolean =>
  p.live && p.planMinUsd > 0 && p.amountUsd !== null && p.amountUsd < p.planMinUsd;

/**
 * The server refuses a real deposit whose reference is shorter than this
 * (`String(txReference).trim().length < 4`). The web only checks for "not
 * empty" and lets the server say no; asking for four here saves the round trip.
 */
export const TX_REFERENCE_MIN = 4;

/** The server caps an uploaded proof at ~700 KB of data: URL. */
export const PROOF_MAX_DATA_URL = 700 * 1024;

/* ── Withdraw ──────────────────────────────────────────────────────── */

export const WITHDRAW_CURRENCIES = ['INR', 'USD', 'USDT'] as const;

export type PayoutType = 'UPI' | 'BANK' | 'CRYPTO';

export const WITHDRAW_METHODS: readonly { id: PayoutType; label: string; sub: string; min: number }[] = [
  { id: 'UPI', label: 'UPI', sub: 'Instant · Free', min: 500 },
  { id: 'BANK', label: 'Bank Transfer', sub: 'NEFT / IMPS · 1-24 hrs', min: 500 },
  { id: 'CRYPTO', label: 'Crypto Wallet', sub: 'USDT / BTC / ETH · ~5min', min: 1000 },
];

const PAYOUT_TYPES: readonly PayoutType[] = ['UPI', 'BANK', 'CRYPTO'];

/** UPI and BANK are domestic rails: they settle in rupees or not at all (the server says so too). */
export const isDomesticRail = (type: string): boolean => type === 'UPI' || type === 'BANK';

/**
 * The payout rails the admin still pays out on — `withdrawalEnabled`, which is
 * a separate switch from the deposit one. Nothing loaded reads as all open: an
 * unreadable setting must not read as "every payout rail is closed". Every
 * rail closed by the admin reads as exactly that, as on the web (Admin →
 * Payments → Withdrawal details decides which rails pay out).
 */
export const openPayoutTypes = (rails: readonly PaymentRail[]): PayoutType[] => {
  if (rails.length === 0) return [...PAYOUT_TYPES];
  return PAYOUT_TYPES.filter((t) => {
    const rail = rails.find((r) => r.id === t);
    return !rail || rail.withdrawalEnabled;
  });
};

/**
 * Whether an add-method form will pass the server's own shape checks
 * (withdrawalMethodController._validateShape) — the same patterns, so the
 * button is live exactly when the server would accept.
 */
export const addMethodReady = (type: PayoutType, f: Readonly<Record<string, string>>): boolean => {
  const v = (k: string): string => (f[k] ?? '').trim();
  if (type === 'BANK') {
    return v('accountHolderName').length > 0 && /^\d{6,20}$/.test(v('accountNumber')) && /^[A-Za-z]{4}0[A-Za-z0-9]{6}$/.test(v('ifsc'));
  }
  if (type === 'UPI') return /^[\w.\-]{2,}@[A-Za-z]{2,}$/.test(v('upiId'));
  return v('network').length > 0 && v('walletAddress').length >= 20 && v('walletAddress').length <= 120;
};

/** The body the server's validator reads — its field names, and nothing else. */
export const addMethodBody = (type: PayoutType, f: Readonly<Record<string, string>>): CreateWithdrawalMethodRequest => {
  const v = (k: string): string => (f[k] ?? '').trim();
  const label = v('label') ? { label: v('label') } : {};
  if (type === 'BANK') {
    return {
      type: 'BANK',
      ...label,
      accountHolderName: v('accountHolderName'),
      accountNumber: v('accountNumber'),
      ifsc: v('ifsc').toUpperCase(),
      ...(v('bankName') ? { bankName: v('bankName') } : {}),
    };
  }
  if (type === 'UPI') return { type: 'UPI', ...label, upiId: v('upiId') };
  return { type: 'CRYPTO', ...label, network: v('network').toUpperCase(), walletAddress: v('walletAddress') };
};

/** Only a VERIFIED destination may receive money. The server says so too. */
export const isUsableMethod = (m: WithdrawalMethod): boolean => m.status === 'VERIFIED';

export const verifiedMethods = (
  methods: readonly WithdrawalMethod[],
  allowTypes?: readonly string[],
): WithdrawalMethod[] =>
  methods.filter((m) => isUsableMethod(m) && (!allowTypes || allowTypes.includes(m.type)));

export type WithdrawStepId = 'account' | 'method' | 'amount' | 'destination' | 'confirm';

export const WITHDRAW_STEPS: readonly { id: WithdrawStepId; label: string }[] = [
  { id: 'account', label: 'Account' },
  { id: 'method', label: 'Method' },
  { id: 'amount', label: 'Amount' },
  { id: 'destination', label: 'Destination' },
  { id: 'confirm', label: 'Confirmation' },
];

/**
 * Practice money pays out nowhere, so the web skips the method and
 * destination steps for it.
 */
export const withdrawSteps = (practice: boolean): readonly { id: WithdrawStepId; label: string }[] =>
  (practice ? WITHDRAW_STEPS.filter((s) => s.id !== 'method' && s.id !== 'destination') : WITHDRAW_STEPS);

/**
 * A share of what is available, to the cent — ROUNDED DOWN. The web rounds
 * to nearest, so "MAX" on 12.345 asked for 12.35 and was refused as more
 * than the balance.
 */
export const shareOf = (available: number, pct: number): string =>
  (Math.floor(((available * pct) / 100) * 100) / 100).toFixed(2);

/* ── Transfer ──────────────────────────────────────────────────────── */

/** The server's sentinels for the two user-level wallets on either side of a transfer. */
export const MAIN_WALLET_ID = 'subscription';
export const BONUS_WALLET_ID = 'bonus';

export const isUserWallet = (id: string): boolean => id === MAIN_WALLET_ID || id === BONUS_WALLET_ID;

export const TRANSFER_CURRENCIES = ['USD', 'EUR', 'GBP', 'INR'] as const;

export interface TransferOption {
  id: string;
  label: string;
}

/**
 * Live accounts plus the Main and Bonus wallets. Practice accounts hold no
 * real money and are never on either side of a transfer.
 */
export const transferOptions = (accounts: readonly TradingAccount[]): TransferOption[] => [
  ...accounts
    .filter((a) => !isPractice(a.accountType))
    .map((a) => ({ id: a.id, label: `${accountName(a)} · ${a.accountType}` })),
  { id: MAIN_WALLET_ID, label: 'Main Wallet · USD' },
  { id: BONUS_WALLET_ID, label: 'Bonus Wallet · USD' },
];

/** What the source of a transfer can give, in the currency chosen. */
export const sourceFree = (p: {
  from: string;
  currency: string;
  balances: readonly WalletBalance[];
  main: MainWallet | null;
  bonus: BonusWallet | null;
}): number => {
  if (p.from === MAIN_WALLET_ID) return toNumber(p.main?.balance);
  if (p.from === BONUS_WALLET_ID) return toNumber(p.bonus?.balance);
  return toNumber(p.balances.find((b) => b.accountId === p.from && b.currency === p.currency)?.free);
};

export interface PeerQuote {
  amount: number;
  fee: number;
  total: number;
  overBudget: boolean;
  belowMin: boolean;
  aboveMax: boolean;
}

/** Sending to another user: the fee is ON TOP, and the total is what must be free. */
export const peerQuote = (amount: number, settings: TransferSettings, free: number): PeerQuote => {
  const fee = settings.feePercent > 0 ? amount * (settings.feePercent / 100) : 0;
  const total = amount + fee;
  return {
    amount,
    fee,
    total,
    overBudget: total > free,
    belowMin: settings.min > 0 && amount > 0 && amount < settings.min,
    aboveMax: settings.max > 0 && amount > settings.max,
  };
};

/* ── Overview ──────────────────────────────────────────────────────── */

export interface FundsTotals {
  balance: number;
  locked: number;
  free: number;
  unrealized: number;
  equity: number;
  /** null when no margin is in use — a ratio over nothing is not a number. */
  marginLevel: number | null;
}

const liveIds = (accounts: readonly TradingAccount[]): Set<string> =>
  new Set(accounts.filter((a) => !isPractice(a.accountType)).map((a) => a.id));

/**
 * The live accounts' money, normalised to USD — Wallet.jsx `totals`.
 *
 * One deliberate difference: the web counts a balance only when its account
 * is typed exactly 'REAL', a legacy type. Every live account is now a plan
 * tier (STANDARD, PRO…), so on the web these totals read $0 for them. Here a
 * live account is anything that is not practice money — the rule the rest of
 * the web page already uses.
 */
export const fundsTotals = (
  balances: readonly WalletBalance[],
  accounts: readonly TradingAccount[],
  positions: readonly Position[],
  rate: number,
): FundsTotals => {
  const live = liveIds(accounts);
  let balance = 0;
  let locked = 0;
  let free = 0;
  for (const b of balances) {
    if (!live.has(b.accountId)) continue;
    balance += toUsd(toNumber(b.balance), b.currency, rate);
    locked += toUsd(toNumber(b.locked), b.currency, rate);
    free += toUsd(toNumber(b.free), b.currency, rate);
  }
  const base = new Map(accounts.map((a) => [a.id, a.baseCurrency]));
  let unrealized = 0;
  for (const p of positions) {
    if (p.isBroker || !live.has(p.accountId)) continue;
    unrealized += toUsd(toNumber(p.unrealizedPnl), base.get(p.accountId), rate);
  }
  const equity = balance + unrealized;
  return { balance, locked, free, unrealized, equity, marginLevel: locked > 0 ? (equity / locked) * 100 : null };
};

export interface OverviewAccountRow {
  account: TradingAccount;
  balanceUsd: number;
  equity: number;
  pnl: number;
  /** P&L as a share of the balance. */
  pct: number;
}

/** "Your Trading Accounts" — live accounts only, each in USD. */
export const overviewAccountRows = (
  accounts: readonly TradingAccount[],
  balances: readonly WalletBalance[],
  positions: readonly Position[],
  rate: number,
): OverviewAccountRow[] =>
  accounts
    .filter((a) => !isPractice(a.accountType))
    .map((account) => {
      const balanceUsd = balances
        .filter((b) => b.accountId === account.id)
        .reduce((s, b) => s + toUsd(toNumber(b.balance), b.currency, rate), 0);
      const pnl = positions
        .filter((p) => !p.isBroker && p.accountId === account.id)
        .reduce((s, p) => s + toUsd(toNumber(p.unrealizedPnl), account.baseCurrency, rate), 0);
      return {
        account,
        balanceUsd,
        equity: balanceUsd + pnl,
        pnl,
        pct: balanceUsd > 0 ? (pnl / balanceUsd) * 100 : 0,
      };
    });

const SETTLED = new Set(['CONFIRMED', 'COMPLETED', 'APPROVED']);
const IN_FLIGHT = new Set(['PENDING', 'PROCESSING']);

/** Money in and out, in USD, from the real records. */
export const moneyFlows = (
  deposits: readonly DepositRequest[],
  withdrawals: readonly WithdrawalRequest[],
  rate: number,
): { totalDeposits: number; totalWithdrawals: number; pendingWithdrawals: number } => {
  const sum = (rows: readonly (DepositRequest | WithdrawalRequest)[], keep: Set<string>): number =>
    rows
      .filter((r) => keep.has(String(r.status).toUpperCase()))
      .reduce((s, r) => s + toUsd(toNumber(r.amount), r.currency, rate), 0);
  return {
    totalDeposits: sum(deposits, SETTLED),
    totalWithdrawals: sum(withdrawals, SETTLED),
    pendingWithdrawals: sum(withdrawals, IN_FLIGHT),
  };
};

/** Open positions, winning and losing — the Open Positions card. */
export const openPositionCounts = (positions: readonly Position[]): { open: number; winning: number; losing: number } => {
  const platform = positions.filter((p) => !p.isBroker);
  const winning = platform.filter((p) => toNumber(p.unrealizedPnl) >= 0).length;
  return { open: platform.length, winning, losing: platform.length - winning };
};

/** The dashboard's win rate, or the closed-trade summary's when it has none. */
export const overviewWinRate = (
  dashboardWinRate: number | null,
  closed: { wins: number; losses: number } | null,
): number | null => {
  if (dashboardWinRate !== null) return dashboardWinRate;
  if (closed && closed.wins + closed.losses > 0) return (closed.wins / (closed.wins + closed.losses)) * 100;
  return null;
};

export type MoneyMoveKind = 'deposit' | 'withdraw';

export interface MoneyMove {
  kind: MoneyMoveKind;
  row: DepositRequest | WithdrawalRequest;
}

/** Deposits and withdrawals, newest first — the "Recent Transactions" strip. */
export const recentMoves = (
  deposits: readonly DepositRequest[],
  withdrawals: readonly WithdrawalRequest[],
  limit?: number,
): MoneyMove[] => {
  const all: MoneyMove[] = [
    ...deposits.map((row) => ({ kind: 'deposit' as const, row })),
    ...withdrawals.map((row) => ({ kind: 'withdraw' as const, row })),
  ].sort((a, b) => (Date.parse(b.row.createdAt) || 0) - (Date.parse(a.row.createdAt) || 0));
  return limit === undefined ? all : all.slice(0, limit);
};

/* ── Transaction history (TransactionHistory.jsx) ──────────────────── */

const METHOD_LABEL: Record<string, string> = {
  UPI: 'UPI',
  BANK: 'Bank Transfer',
  CRYPTO: 'Crypto',
  CARD: 'Card',
  RAZORPAY: 'Razorpay',
  DEMO: 'Wallet Balance',
  MANUAL: 'Manual',
};

const LEDGER_TYPE: Record<string, string> = {
  TRADE_OPEN: 'Trade Open',
  TRADE_CLOSE: 'Trade Close',
  FEE: 'Fee',
  ADJUSTMENT: 'Adjustment',
  TRANSFER: 'Internal Transfer',
  INTERNAL_TRANSFER_OUT: 'Transfer Sent',
  INTERNAL_TRANSFER_IN: 'Transfer Received',
  DEPOSIT: 'Deposit',
  WITHDRAWAL: 'Withdrawal',
  CONVERSION: 'Conversion',
};

export const methodLabel = (m: string | null | undefined): string =>
  METHOD_LABEL[String(m || '').toUpperCase()] ?? (m && m !== '—' ? String(m) : 'System');

/** TXN-XXXXXXXXXXXX — the last twelve of the record id. */
export const txnDisplayId = (raw: string | null | undefined): string =>
  `TXN-${String(raw || '').slice(-12).toUpperCase().padStart(12, '0')}`;

export interface HistoryRow {
  id: string;
  kind: 'deposit' | 'withdrawal' | 'ledger';
  date: string;
  /** Signed: a withdrawal is negative whatever the record says. */
  amount: number;
  currency: string;
  status: string;
  type: string;
  method: string;
  /** May carry a line break before a detail, as the web lays it out. */
  receivedFrom: string;
  destination: string;
  description: string;
  accountId: string | null;
  /** The raw ledger type, for the category; null on deposits and withdrawals. */
  ledgerType: string | null;
  category: string;
}

type RowSansCategory = Omit<HistoryRow, 'category'>;

export const normalizeDeposit = (d: DepositRequest): RowSansCategory => {
  const method = String(d.method || '').toUpperCase();
  let receivedFrom = 'External';
  if (method === 'UPI') receivedFrom = d.senderUpiId ? `UPI ID\n${d.senderUpiId}` : 'UPI ID';
  else if (method === 'BANK') receivedFrom = 'Bank Account';
  else if (method === 'CRYPTO') receivedFrom = 'Crypto Wallet';
  else if (method === 'CARD') receivedFrom = 'Card';
  return {
    id: d.id,
    kind: 'deposit',
    date: d.createdAt,
    amount: toNumber(d.amount),
    currency: d.currency || 'INR',
    status: d.status || 'PENDING',
    type: 'Deposit',
    method: methodLabel(d.method),
    receivedFrom,
    destination: 'Main Wallet',
    description: d.note || `Deposit via ${methodLabel(d.method)}`,
    accountId: d.accountId,
    ledgerType: null,
  };
};

export const normalizeWithdrawal = (w: WithdrawalRequest): RowSansCategory => {
  const method = String(w.method || '').toUpperCase();
  let destination = w.destination || 'External';
  if (method === 'UPI') destination = w.upiId ? `UPI ID\n${w.upiId}` : (w.destination || 'UPI ID');
  else if (method === 'BANK') destination = w.destination || 'Bank Account';
  else if (method === 'CRYPTO') destination = w.destination || 'Crypto Wallet';
  return {
    id: w.id,
    kind: 'withdrawal',
    date: w.createdAt,
    amount: -Math.abs(toNumber(w.amount)),
    currency: w.currency || 'INR',
    status: w.status || 'PENDING',
    type: 'Withdrawal',
    method: methodLabel(w.method),
    receivedFrom: 'Main Wallet',
    destination,
    description: w.note || `Withdrawal via ${methodLabel(w.method)}`,
    accountId: w.accountId,
    ledgerType: null,
  };
};

export const normalizeLedger = (l: LedgerEntry): RowSansCategory => {
  const type = LEDGER_TYPE[l.type] ?? (l.type || 'Other');
  const amt = toNumber(l.amount);
  const cp = l.counterparty;
  let receivedFrom = '-';
  let destination = '-';
  let method = 'System';
  if (l.type === 'TRADE_OPEN') { receivedFrom = 'Main Wallet'; destination = 'Trading Account'; }
  else if (l.type === 'TRADE_CLOSE') { receivedFrom = 'Trading Account'; destination = 'Main Wallet'; }
  else if (l.type === 'FEE') { receivedFrom = '-'; destination = 'System'; }
  else if (l.type === 'ADJUSTMENT') { receivedFrom = 'System'; destination = 'Main Wallet'; }
  else if (l.type === 'INTERNAL_TRANSFER_OUT') { method = 'Internal'; receivedFrom = 'Main Wallet'; destination = cp || 'User Wallet'; }
  else if (l.type === 'INTERNAL_TRANSFER_IN') { method = 'Internal'; receivedFrom = cp || 'User Wallet'; destination = 'Main Wallet'; }
  else if (l.type === 'TRANSFER') { method = 'Internal'; receivedFrom = amt >= 0 ? 'Wallet' : 'Main Wallet'; destination = amt >= 0 ? 'Main Wallet' : 'Wallet'; }
  return {
    id: l.id,
    kind: 'ledger',
    date: l.createdAt,
    amount: amt,
    currency: l.currency || 'USD',
    status: 'COMPLETED',
    type,
    method,
    receivedFrom,
    destination,
    description: l.description || type,
    accountId: l.accountId,
    ledgerType: l.type,
  };
};

/** The full category set the Type filter always offers, whatever the data holds. */
export const TYPE_CATEGORIES: readonly string[] = [
  'Deposit',
  'Withdrawal',
  'Transfer - Internal',
  'Transfer - External',
  'Transfer - Wallet to Account',
  'Transfer - Account to Wallet',
  'Transfer - Wallet to Wallet',
  'Trade Open',
  'Trade Close',
  'Fee',
  'Commission',
  'Charge',
  'Investment',
  'Bonus',
  'Referral Commission Earned',
  'Referral Deposit Bonus',
  'Others',
];

/** Every status a deposit, withdrawal or ledger row can carry. */
export const ALL_STATUSES: readonly string[] = ['PENDING', 'PROCESSING', 'CONFIRMED', 'APPROVED', 'COMPLETED', 'REJECTED', 'CANCELLED'];

/** Exactly one category per row, so the Type toggles filter cleanly. */
export const categoryOf = (row: RowSansCategory): string => {
  if (row.kind === 'deposit') return 'Deposit';
  if (row.kind === 'withdrawal') return 'Withdrawal';
  const t = row.ledgerType;
  if (t === 'TRANSFER') return 'Transfer - Internal';
  if (t === 'INTERNAL_TRANSFER_OUT' || t === 'INTERNAL_TRANSFER_IN') return 'Transfer - External';
  if (t === 'TRADE_OPEN') return 'Trade Open';
  if (t === 'TRADE_CLOSE') return 'Trade Close';
  if (t === 'FEE') return 'Fee';
  const s = `${row.type} ${row.description}`.toLowerCase();
  if (s.includes('wallet to account')) return 'Transfer - Wallet to Account';
  if (s.includes('account to wallet')) return 'Transfer - Account to Wallet';
  if (s.includes('wallet to wallet')) return 'Transfer - Wallet to Wallet';
  if (s.includes('referral') && s.includes('commission')) return 'Referral Commission Earned';
  if (s.includes('referral') && (s.includes('deposit') || s.includes('bonus'))) return 'Referral Deposit Bonus';
  if (s.includes('commission')) return 'Commission';
  if (s.includes('bonus')) return 'Bonus';
  if (s.includes('charge')) return 'Charge';
  if (s.includes('invest')) return 'Investment';
  return 'Others';
};

/**
 * One list out of three sources, newest first. Ledger DEPOSIT and WITHDRAWAL
 * postings are dropped: they duplicate the request records, which carry the
 * whole lifecycle (pending, rejected) where the ledger only posts what settled.
 */
export const buildHistoryRows = (
  deposits: readonly DepositRequest[],
  withdrawals: readonly WithdrawalRequest[],
  ledger: readonly LedgerEntry[],
): HistoryRow[] =>
  [
    ...deposits.map(normalizeDeposit),
    ...withdrawals.map(normalizeWithdrawal),
    ...ledger.filter((e) => e.type !== 'DEPOSIT' && e.type !== 'WITHDRAWAL').map(normalizeLedger),
  ]
    .map((r) => ({ ...r, category: categoryOf(r) }))
    .sort((a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0));

/** Every known status, plus any unexpected one the data carries. */
export const statusOptionsOf = (rows: readonly HistoryRow[]): string[] => {
  const extra = [...new Set(rows.map((r) => r.status).filter(Boolean))]
    .filter((s) => !ALL_STATUSES.includes(s))
    .sort();
  return [...ALL_STATUSES, ...extra];
};

export interface HistoryFilter {
  range: string;
  custom: { from: string; to: string };
  /** 'all' or an account id. */
  accountId: string;
  types: readonly string[];
  statuses: readonly string[];
  search: string;
}

export const filterHistory = (rows: readonly HistoryRow[], f: HistoryFilter, now: Date = new Date()): HistoryRow[] => {
  const q = f.search.trim().toLowerCase();
  return rows.filter((r) => {
    if (!matchesDateRange(r.date, f.range, f.custom, now)) return false;
    if (f.accountId !== 'all' && r.accountId !== f.accountId) return false;
    if (!f.types.includes(r.category)) return false;
    if (!f.statuses.includes(r.status)) return false;
    if (q) {
      const hay = `${txnDisplayId(r.id)} ${r.description} ${r.destination} ${r.receivedFrom} ${r.type} ${r.method}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
};

export const DATE_PRESETS: readonly { key: string; label: string }[] = [
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: '7d', label: 'Last 7 Days' },
  { key: '30d', label: 'Last 30 Days' },
  { key: '90d', label: 'Last 90 Days' },
  { key: '3m', label: 'Last 3 Months' },
  { key: '6m', label: 'Last 6 Months' },
  { key: '1y', label: 'Last 1 Year' },
  { key: 'all', label: 'All Time' },
  { key: 'custom', label: 'Custom Range' },
];

export const PAGE_SIZES: readonly number[] = [15, 25, 50, 100];

/** 1 … 4 5 [6] 7 8 … 20 — the web's pager. */
export const pageNumbers = (totalPages: number, current: number, win = 2): (number | '…')[] => {
  const out: (number | '…')[] = [];
  for (let i = 1; i <= totalPages; i++) {
    if (i === 1 || i === totalPages || Math.abs(i - current) <= win) out.push(i);
    else if (out[out.length - 1] !== '…') out.push('…');
  }
  return out;
};

/** The web's Export: the filtered rows plus the trader's own notes. */
export const historyCsv = (rows: readonly HistoryRow[], notes: Readonly<Record<string, string>>): string => {
  const cols = ['Date & Time', 'Transaction ID', 'Amount', 'Currency', 'Status', 'Type', 'Payment Method', 'Received From', 'Destination', 'Description', 'Note'];
  const esc = (v: unknown): string => `"${String(v ?? '').replace(/\n/g, ' ').replace(/"/g, '""')}"`;
  const lines = [cols.map(esc).join(',')];
  for (const r of rows) {
    lines.push([
      fmtTxnDateTime(r.date), txnDisplayId(r.id), r.amount.toFixed(2), r.currency, r.status,
      r.type, r.method, r.receivedFrom, r.destination, r.description, notes[r.id] ?? '',
    ].map(esc).join(','));
  }
  return lines.join('\n');
};

/* ── Main Wallet (SubscriptionWallet.jsx) ──────────────────────────── */

/**
 * When the plan period ends: `expiresAt`, or `nextBillingAt` for a postpaid
 * plan, which has no expiry on purpose (utils/planPeriod.js on the web).
 */
export const planCountdown = (
  sub: Pick<MySubscription, 'renewsAt' | 'renewsKind'> | null,
  now: Date = new Date(),
): { expired: boolean; label: string } | null => {
  const end = parseDate(sub?.renewsAt);
  if (!end) return null;
  const ms = end.getTime() - now.getTime();
  if (ms <= 0) {
    // A postpaid anchor in the past means "not billed yet", never "lapsed".
    return sub?.renewsKind === 'billing'
      ? { expired: false, label: 'Billing due' }
      : { expired: true, label: 'Expired' };
  }
  const days = Math.floor(ms / 86_400_000);
  const hours = Math.floor((ms % 86_400_000) / 3_600_000);
  return { expired: false, label: `${days}d ${hours}h` };
};

/** The date itself — named for what it is, the day access ends or the day money is taken. */
export const planPeriodLabel = (
  sub: Pick<MySubscription, 'renewsAt' | 'renewsKind'> | null,
  empty = 'No renewal scheduled',
): string => {
  const end = parseDate(sub?.renewsAt);
  if (!end) return empty;
  return sub?.renewsKind === 'billing' ? `Next bill ${fmtDay(end)}` : fmtDay(end);
};

export const SUBSCRIPTION_STATUS: Readonly<Record<string, { label: string; tone: StatusTone }>> = {
  ACTIVE: { label: 'Active', tone: 'up' },
  TRIAL: { label: 'Trial', tone: 'accent' },
  EXPIRED: { label: 'Expired', tone: 'down' },
  CANCELLED: { label: 'Cancelled', tone: 'warning' },
  PENDING_PAYMENT: { label: 'Payment pending', tone: 'warning' },
  FREE: { label: 'Free plan', tone: 'secondary' },
  NONE: { label: 'No subscription', tone: 'secondary' },
};

export const subscriptionStatus = (sub: Pick<MySubscription, 'status' | 'planCode'> | null): { label: string; tone: StatusTone } => {
  const code = sub?.status || (sub?.planCode === 'FREE' ? 'FREE' : 'NONE');
  return SUBSCRIPTION_STATUS[code.toUpperCase()] ?? { label: code, tone: 'secondary' };
};

export const TRADING_METHOD_ID = 'TRADING';

export interface MainDepositMethod {
  id: string;
  label: string;
  sub: string;
  min: number;
  kind: 'manual' | 'instant';
  rail: PaymentRail | null;
}

/** SubscriptionWallet.jsx FIXED_METHODS — its own minimums, not the trading wallet's. */
const MAIN_FIXED: Record<string, { label: string; sub: string; min: number }> = {
  UPI: { label: 'UPI', sub: 'Instant · Free', min: 100 },
  BANK: { label: 'Bank Transfer', sub: 'NEFT / IMPS · 1-3 hrs', min: 100 },
  CRYPTO: { label: 'Crypto (USDT)', sub: 'TRC20 · ~5 min', min: 10 },
  SKRILL: { label: 'Skrill', sub: 'Instant', min: 10 },
  NETELLER: { label: 'Neteller', sub: 'Instant', min: 10 },
};

/** The manual rails the admin left on, then the instant transfer from a trading account. */
export const mainDepositMethods = (rails: readonly PaymentRail[]): MainDepositMethod[] => [
  ...rails
    .filter((r) => r.depositEnabled)
    .map((r): MainDepositMethod => {
      const fixed = r.custom ? undefined : MAIN_FIXED[r.id];
      return {
        id: r.id,
        label: fixed?.label ?? r.label,
        sub: fixed?.sub ?? 'Manual',
        min: fixed?.min ?? (r.min ?? 10),
        kind: 'manual',
        rail: r,
      };
    }),
  { id: TRADING_METHOD_ID, label: 'Trading account', sub: 'Instant transfer', min: 1, kind: 'instant', rail: null },
];

/** min, 5×, 10×, 50× — the web's quick amounts. */
export const mainPresets = (min: number): number[] => [min, min * 5, min * 10, min * 50];

/** A Main Wallet row is money IN when it is a credit or a refund. */
export const isMainCredit = (t: WalletTxn): boolean => t.transactionType === 'CREDIT' || t.transactionType === 'REFUND';

/* ── Bonus Wallet (BonusWallet.jsx) ────────────────────────────────── */

const BONUS_REASON: Record<string, string> = {
  REFERRAL_COMMISSION: 'Referral Commission',
  PARTNER_COMMISSION: 'Partner Commission',
  REVENUE_SHARE: 'Revenue Share',
  BONUS_REWARD: 'Bonus Reward',
  DEPOSIT: 'Deposit',
  TRANSFER_IN: 'Internal Transfer In',
  TRANSFER_OUT: 'Internal Transfer Out',
  ADMIN_CREDIT: 'Admin Credit',
  ADMIN_DEBIT: 'Admin Debit',
};

export const reasonLabel = (reason: string): string => BONUS_REASON[reason] ?? reason.replace(/_/g, ' ');

export const BONUS_STATUSES: readonly string[] = ['SUCCESS', 'PENDING', 'FAILED'];

/** The reasons actually present, sorted by their label. */
export const bonusTypeOptions = (txns: readonly WalletTxn[]): string[] =>
  [...new Set(txns.map((t) => t.reason).filter(Boolean))].sort((a, b) => reasonLabel(a).localeCompare(reasonLabel(b)));

export interface BonusFilter {
  q: string;
  type: string;
  status: string;
  /** '' | 'CREDIT' | 'DEBIT' */
  dir: string;
  from: string;
  to: string;
}

export const EMPTY_BONUS_FILTER: BonusFilter = { q: '', type: '', status: '', dir: '', from: '', to: '' };

export const hasBonusFilter = (f: BonusFilter): boolean =>
  !!(f.q.trim() || f.type || f.status || f.dir || f.from || f.to);

export const filterBonusTxns = (txns: readonly WalletTxn[], f: BonusFilter): WalletTxn[] => {
  const q = f.q.trim().toLowerCase();
  return txns.filter((t) => {
    if (f.type && t.reason !== f.type) return false;
    if (f.status && (t.status || 'SUCCESS') !== f.status) return false;
    if (f.dir && t.transactionType !== f.dir) return false;
    if ((f.from || f.to) && !inCustomRange(t.createdAt, f.from, f.to)) return false;
    if (q) {
      const hay = `${reasonLabel(t.reason)} ${t.note ?? ''} ${t.id}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
};

/* ── A new trading account (NewAccountConfigure.jsx) ───────────────── */

export const LEVERAGE_LADDER: readonly number[] = [1, 2, 5, 10, 20, 50, 100, 200, 400, 500, 600, 800, 1000, 2000];
/** How the web writes "1:Unlimited". */
export const UNLIMITED_LEVERAGE = 999999;

export const leverageLabel = (n: number): string => (n >= UNLIMITED_LEVERAGE ? '1:Unlimited' : `1:${n}`);

/** The ladder and Unlimited, with everything above the tier's cap locked. */
export const leverageOptions = (cap: number | null): { value: number; locked: boolean }[] => {
  const hasCap = typeof cap === 'number' && Number.isFinite(cap) && cap > 0;
  return [...LEVERAGE_LADDER, UNLIMITED_LEVERAGE].map((value) => ({ value, locked: hasCap && value > (cap as number) }));
};

export const ACCOUNT_CURRENCIES = ['USD', 'INR', 'EUR', 'GBP'] as const;

export interface NewAccountPayload {
  accountType: string;
  baseCurrency: string;
  leverage: number;
  nickname: string;
  initialBalance?: number;
}

/**
 * What the web posts to /user/accounts. A demo account is always
 * 1:Unlimited with a $100,000 practice seed; a real one takes the tier's code.
 */
export const newAccountPayload = (p: {
  plan: Pick<AccountPlan, 'code' | 'name' | 'maxLeverage'>;
  mode: 'REAL' | 'DEMO';
  nickname: string;
  baseCurrency: string;
  leverage: number;
}): NewAccountPayload => {
  if (p.mode === 'DEMO') {
    return {
      accountType: 'DEMO',
      baseCurrency: p.baseCurrency,
      leverage: UNLIMITED_LEVERAGE,
      nickname: p.nickname.trim() || `${p.plan.name} Practice`,
      initialBalance: 100000,
    };
  }
  const tierDefault = p.plan.maxLeverage ?? UNLIMITED_LEVERAGE;
  return {
    accountType: p.plan.code,
    baseCurrency: p.baseCurrency,
    leverage: Number(p.leverage) || tierDefault,
    nickname: p.nickname.trim() || p.plan.name,
  };
};

/** A nickname as the rename saves it, or the reason it cannot be. */
export const cleanNickname = (raw: string): { ok: true; value: string } | { ok: false; reason: string } => {
  const value = raw.replace(/\s+/g, ' ').trim();
  if (!value) return { ok: false, reason: 'Nickname cannot be empty' };
  if (value.length > 40) return { ok: false, reason: 'Nickname too long (max 40)' };
  return { ok: true, value };
};
