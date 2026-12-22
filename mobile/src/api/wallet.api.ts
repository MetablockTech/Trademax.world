import { ENDPOINTS } from '@/constants/env';
import type {
  DepositRequest,
  LedgerEntry,
  PaymentRail,
  PayToRow,
  RazorpayOrder,
  Recipient,
  TransferSettings,
  WalletBalance,
  WithdrawalMethod,
  WithdrawalRequest,
} from '@/types/wallet';

import { del, get, post } from './client';

/**
 * The wallet, as the server actually answers.
 *
 * Every adapter below tolerates a missing field rather than trusting the
 * shape. These endpoints predate the app and are shared with a web client that
 * reads them differently — and the History tab has already been taken down
 * once by assuming a response was an array when it was an envelope.
 */

const str = (v: unknown, fallback = ''): string =>
  (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : fallback);

/** A trimmed string, or null when there is nothing in it. */
const text = (v: unknown): string | null => {
  const s = str(v).trim();
  return s === '' ? null : s;
};

/** Decimal strings, never parsed. A float round-trip loses cents. */
const dec = (v: unknown, fallback = '0'): string => {
  if (typeof v === 'string' && v.trim() !== '') return v;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return fallback;
};

const num = (v: unknown, fallback = 0): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
};

const id = (raw: Record<string, unknown>): string =>
  str(raw._id) || str(raw.id) || '';

const obj = (v: unknown): Record<string, unknown> =>
  (v && typeof v === 'object' && !Array.isArray(v) ? v : {}) as Record<string, unknown>;

/**
 * Rows out of a response that may be a bare array OR an envelope.
 *
 * `{ items }` and `{ data }` both appear across this API. A caller that
 * assumed one shape is exactly how the History tab died with
 * "(rows ?? []).map is not a function".
 */
const rowsOf = (body: unknown): Record<string, unknown>[] => {
  if (Array.isArray(body)) return body as Record<string, unknown>[];
  if (body && typeof body === 'object') {
    const env = body as Record<string, unknown>;
    for (const key of ['items', 'data', 'rows', 'entries']) {
      if (Array.isArray(env[key])) return env[key] as Record<string, unknown>[];
    }
  }
  return [];
};

const adaptBalance = (raw: Record<string, unknown>): WalletBalance => ({
  accountId: str(raw.accountId),
  currency: str(raw.currency, 'USD').toUpperCase(),
  balance: dec(raw.balance),
  locked: dec(raw.locked),
  // The server computes `free` so both sides agree. Recomputing it here would
  // make the app and the web disagree the moment the rule changes.
  free: dec(raw.free, dec(raw.balance)),
});

const adaptLedger = (raw: Record<string, unknown>): LedgerEntry => ({
  id: id(raw),
  type: str(raw.type, 'UNKNOWN'),
  currency: str(raw.currency, 'USD').toUpperCase(),
  // Carried through SIGNED, as stored. Re-deriving the sign from `type` would
  // show a reversal or a correction the wrong way round.
  amount: dec(raw.amount),
  balanceAfter: dec(raw.balanceAfter),
  // The ledger's field is `note`. This read `description` alone, which the
  // server has never sent, so every row came back with no description at all.
  description: text(raw.description) ?? text(raw.note),
  accountId: text(raw.accountId),
  counterparty: text(obj(raw.counterparty).name),
  createdAt: str(raw.createdAt),
});

const adaptDeposit = (raw: Record<string, unknown>): DepositRequest => ({
  id: id(raw),
  currency: str(raw.currency, 'USD').toUpperCase(),
  amount: dec(raw.amount),
  method: str(raw.method, '—'),
  status: str(raw.status, 'PENDING').toUpperCase(),
  txReference: text(raw.txReference),
  note: text(raw.note),
  accountId: text(raw.accountId),
  senderUpiId: text(raw.senderUpiId),
  createdAt: str(raw.createdAt),
});

const adaptWithdrawal = (raw: Record<string, unknown>): WithdrawalRequest => ({
  id: id(raw),
  currency: str(raw.currency, 'USD').toUpperCase(),
  amount: dec(raw.amount),
  method: str(raw.method, '—'),
  status: str(raw.status, 'PENDING').toUpperCase(),
  accountId: text(raw.accountId),
  destination: text(raw.destination),
  upiId: text(raw.upiId),
  note: text(raw.note),
  createdAt: str(raw.createdAt),
});

/**
 * A payout destination.
 *
 * The server masks the destination itself (`masked`) and sends the trader's
 * label, or the masked form when there is none. The older fallbacks stay for
 * a server that predates `toSafeJSON`, so a row is never shown nameless.
 */
const adaptWithdrawalMethod = (raw: Record<string, unknown>): WithdrawalMethod => {
  const label =
    text(raw.label) ||
    text(raw.masked) ||
    text(raw.maskedAccountNumber) ||
    text(raw.upiId) ||
    text(raw.cryptoAddress) ||
    text(raw.bankAccountNumber);
  return {
    id: id(raw),
    type: str(raw.type, '—').toUpperCase(),
    status: str(raw.status, 'PENDING').toUpperCase(),
    label,
    masked: text(raw.masked),
    rejectionReason: text(raw.rejectionReason),
    createdAt: text(raw.createdAt),
  };
};

/* ── Payment rails ─────────────────────────────────────────────────── */

/**
 * The fixed rails, in the order and with the names the web's deposit wizard
 * uses (Wallet.jsx FIXED_MANUAL).
 *
 * Offered unless the admin switched them OFF — exactly the web's
 * `payDetails?.[id]?.enabled !== false`. A rail with no details configured is
 * still offered, and the screen then says the details are not set up yet
 * rather than hiding a way to pay that the web shows.
 */
const FIXED_RAILS: readonly { id: string; label: string }[] = [
  { id: 'UPI', label: 'UPI' },
  { id: 'BANK', label: 'Bank Transfer' },
  { id: 'CRYPTO', label: 'Crypto (USDT)' },
  { id: 'SKRILL', label: 'Skrill' },
  { id: 'NETELLER', label: 'Neteller' },
];

/** A settings key that is a switch or a display hint, never somewhere to send money. */
const CONTROL_KEYS = new Set(['enabled', 'withdrawalenabled', 'id', 'label', 'emoji', 'min', 'note', 'qr', 'fields']);

/**
 * "Pay to these details", per rail — the web's own rows and labels.
 *
 * A custom rail carries its rows in `fields` ({label, value, copy}); one
 * written by hand without them still shows whatever scalar keys it has, so a
 * rail configured last week never renders blank.
 */
const payToRows = (railId: string | null, c: Record<string, unknown>): PayToRow[] => {
  let rows: { label: string; value: unknown; copy: boolean }[];
  if (railId === 'UPI') {
    rows = [
      { label: 'UPI ID', value: c.upiId, copy: true },
      { label: 'Beneficiary', value: c.payeeName, copy: false },
    ];
  } else if (railId === 'BANK') {
    rows = [
      { label: 'Beneficiary', value: c.accountName, copy: false },
      { label: 'Bank A/C', value: c.accountNumber, copy: true },
      { label: 'IFSC', value: c.ifsc, copy: true },
      { label: 'Bank', value: c.bankName, copy: false },
    ];
  } else if (railId === 'CRYPTO') {
    rows = [
      { label: 'Address', value: c.address, copy: true },
      { label: 'Network', value: c.network, copy: false },
    ];
  } else if (railId === 'SKRILL' || railId === 'NETELLER') {
    rows = [{ label: 'Email', value: c.email, copy: true }];
  } else if (Array.isArray(c.fields)) {
    rows = (c.fields as unknown[]).map((f) => {
      const field = obj(f);
      return { label: str(field.label) || '—', value: field.value, copy: field.copy !== false };
    });
  } else {
    rows = Object.entries(c)
      .filter(([key, value]) => !CONTROL_KEYS.has(key.toLowerCase()) && (typeof value === 'string' || typeof value === 'number'))
      .map(([key, value]) => ({ label: key, value, copy: true }));
  }
  return rows
    .map((r) => ({ label: r.label, value: text(r.value) ?? '', copy: r.copy }))
    .filter((r) => r.value !== '');
};

/** Only an image URL is a QR code; anything else in the field is not shown. */
const qrOf = (v: unknown): string | null => {
  const s = text(v);
  return s && /^(data:image\/|https?:\/\/)/i.test(s) ? s : null;
};

/** Absent reads as ON — see PaymentRail. */
const on = (config: Record<string, unknown>, key: string): boolean => config[key] !== false;

/**
 * What to offer when the settings did not load at all: the fixed rails, open,
 * with nothing to pay to yet — the web's list when `payDetails` is null.
 */
export const DEFAULT_RAILS: readonly PaymentRail[] = FIXED_RAILS.map((r) => ({
  ...r,
  depositEnabled: true,
  withdrawalEnabled: true,
  rows: [],
  note: null,
  qr: null,
  min: null,
  emoji: null,
  custom: false,
}));

/**
 * The payment rails, from the admin's own settings document.
 *
 * Each rail carries its OWN rows. The first version of this flattened the
 * whole document into one list, so a trader paying by UPI was shown the bank
 * account and the crypto address underneath it.
 */
const adaptPaymentRails = (body: unknown): PaymentRail[] => {
  const doc = obj(body);
  const out: PaymentRail[] = FIXED_RAILS.map((rail) => {
    const c = obj(doc[rail.id]);
    return {
      id: rail.id,
      label: rail.label,
      depositEnabled: on(c, 'enabled'),
      // No stored withdrawal switch → the deposit one, the shared rule the web
      // and the server apply (backend utils/paymentMethods railEnabled).
      withdrawalEnabled: c.withdrawalEnabled === undefined || c.withdrawalEnabled === null
        ? on(c, 'enabled')
        : on(c, 'withdrawalEnabled'),
      rows: payToRows(rail.id, c),
      note: text(c.note),
      qr: qrOf(c.qr),
      min: null,
      emoji: null,
      custom: false,
    };
  });

  // Admin-defined rails. Posted by LABEL, which is what the web sends and
  // what an approver reads off the row.
  const seen = new Set(out.map((r) => r.id));
  const custom = Array.isArray(doc.custom) ? (doc.custom as unknown[]) : [];
  for (const item of custom) {
    const c = obj(item);
    const label = str(c.label).trim();
    if (!label || seen.has(label)) continue;
    seen.add(label);
    const min = num(c.min);
    out.push({
      id: label,
      label,
      depositEnabled: on(c, 'enabled'),
      // A custom rail is a way IN. Nothing pays out to one, so it is never
      // offered as a withdrawal destination.
      withdrawalEnabled: false,
      rows: payToRows(null, c),
      note: text(c.note),
      qr: qrOf(c.qr),
      min: min > 0 ? min : null,
      emoji: text(c.emoji),
      custom: true,
    });
  }

  return out;
};

/* ── Requests ──────────────────────────────────────────────────────── */

export interface CreateDepositRequest {
  accountId: string;
  currency: string;
  /** A Decimal string, straight from the input. Never a number. */
  amount: string;
  method: string;
  txReference?: string;
  note?: string;
  senderName?: string;
  senderUpiId?: string;
  /** Last four digits only. */
  senderBankAccount?: string;
  /** Proof of payment as a data: URL — required by the server on a real account. */
  screenshot?: string;
  screenshotMimeType?: string;
}

/**
 * A withdrawal names its destination by ID. It cannot describe one.
 *
 * This used to carry `upiId`, `bankAccountNumber`, `bankIFSC`, `cryptoAddress`
 * and the rest straight off the form. The server discards every one of those
 * fields — it resolves the destination from a saved, VERIFIED row and refuses
 * the request outright when none is named (WITHDRAWAL_METHOD_REQUIRED). So the
 * app was posting a payout destination that decided nothing, to an endpoint
 * that was going to reject the whole request anyway: every mobile withdrawal
 * failed, and the account number was sent over the wire for no purpose.
 *
 * Naming the destination by id is the point of the rule, not a detail of it.
 * Anything typed at withdrawal time is chosen by whoever is holding the phone,
 * which is exactly what verification exists to stop mattering.
 */
export interface CreateWithdrawalRequest {
  accountId: string;
  currency: string;
  amount: string;
  /**
   * The rail. The server takes it from the saved row's own type and ignores
   * this — except on a DEMO account, where the auto-approved row is labelled
   * with it. Sent so that label is right, never to choose the rail.
   */
  method: string;
  /** The only thing here that decides where money goes. */
  withdrawalMethodId: string;
}

/**
 * Registering a destination — the step that has to happen before a withdrawal.
 *
 * Field names are the server's (`walletAddress`, not `cryptoAddress`;
 * `network`, not `cryptoNetwork`), because the shape validator reads these
 * exact keys and a near-miss is refused as an invalid method rather than as a
 * typo.
 */
export type CreateWithdrawalMethodRequest =
  | { type: 'UPI'; label?: string; upiId: string }
  | {
    type: 'BANK';
    label?: string;
    accountHolderName: string;
    accountNumber: string;
    ifsc: string;
    bankName?: string;
  }
  | { type: 'CRYPTO'; label?: string; network: string; walletAddress: string };

export interface ConvertRequest {
  accountId: string;
  fromCurrency: string;
  toCurrency: string;
  amount: string;
}

/**
 * Between two of the trader's own places. `'subscription'` (the Main Wallet)
 * and `'bonus'` are the server's own sentinels for the two user-level wallets.
 */
export interface TransferRequest {
  fromAccountId: string;
  toAccountId: string;
  currency: string;
  amount: string;
}

export interface TransferToUserRequest {
  /** A trading account, or `'subscription'` for the Main Wallet. */
  fromAccountId: string;
  currency: string;
  amount: string;
  note?: string;
  recipientUserId: string;
}

const adaptRecipient = (raw: Record<string, unknown>): Recipient => ({
  id: id(raw),
  name: str(raw.name) || str(raw.email) || 'User',
  email: text(raw.email),
  userUid: text(raw.userUid),
  avatarUrl: text(raw.avatarUrl),
});

export const walletApi = {
  async balances(accountId?: string): Promise<WalletBalance[]> {
    const body = await get<unknown>(
      ENDPOINTS.wallets,
      { params: accountId ? { accountId } : {} },
      'wallet.balances',
    );
    return rowsOf(body).map(adaptBalance);
  },

  async ledger(accountId?: string, limit = 50): Promise<LedgerEntry[]> {
    const body = await get<unknown>(
      ENDPOINTS.walletLedger,
      { params: { limit, ...(accountId ? { accountId } : {}) } },
      'wallet.ledger',
    );
    return rowsOf(body).map(adaptLedger);
  },

  async paymentRails(): Promise<PaymentRail[]> {
    const body = await get<unknown>(ENDPOINTS.walletDepositDetails, {}, 'wallet.depositDetails');
    return adaptPaymentRails(body);
  },

  async deposits(): Promise<DepositRequest[]> {
    const body = await get<unknown>(ENDPOINTS.walletDeposits, {}, 'wallet.deposits');
    return rowsOf(body).map(adaptDeposit);
  },

  async createDeposit(req: CreateDepositRequest): Promise<DepositRequest> {
    const body = await post<unknown>(ENDPOINTS.walletDeposits, req, {}, 'wallet.createDeposit');
    // The server may answer the row itself or wrap it — take whichever.
    const raw = (body && typeof body === 'object' && 'deposit' in (body as object)
      ? (body as Record<string, unknown>).deposit
      : body) as Record<string, unknown>;
    return adaptDeposit(raw ?? {});
  },

  async withdrawals(): Promise<WithdrawalRequest[]> {
    const body = await get<unknown>(ENDPOINTS.walletWithdrawals, {}, 'wallet.withdrawals');
    return rowsOf(body).map(adaptWithdrawal);
  },

  async createWithdrawal(req: CreateWithdrawalRequest): Promise<WithdrawalRequest> {
    const body = await post<unknown>(
      ENDPOINTS.walletWithdrawals,
      req,
      {},
      'wallet.createWithdrawal',
    );
    const raw = (body && typeof body === 'object' && 'withdrawal' in (body as object)
      ? (body as Record<string, unknown>).withdrawal
      : body) as Record<string, unknown>;
    return adaptWithdrawal(raw ?? {});
  },

  async withdrawalMethods(): Promise<WithdrawalMethod[]> {
    const body = await get<unknown>(
      ENDPOINTS.walletWithdrawalMethods,
      {},
      'wallet.withdrawalMethods',
    );
    return rowsOf(body).map(adaptWithdrawalMethod);
  },

  /**
   * Register a destination. It lands PENDING and cannot receive money until
   * it is verified — which is the whole reason it is registered ahead of time
   * rather than typed when someone is in a hurry to withdraw.
   */
  async createWithdrawalMethod(req: CreateWithdrawalMethodRequest): Promise<WithdrawalMethod> {
    const body = await post<unknown>(
      ENDPOINTS.walletWithdrawalMethods,
      req,
      {},
      'wallet.createWithdrawalMethod',
    );
    const raw = (body && typeof body === 'object' && 'method' in (body as object)
      ? (body as Record<string, unknown>).method
      : body) as Record<string, unknown>;
    return adaptWithdrawalMethod(raw ?? {});
  },

  /**
   * Archive a destination — the server never hard-deletes one, because past
   * withdrawals point at it and the record of where money went has to outlive
   * the user tidying their list.
   */
  async removeWithdrawalMethod(methodId: string): Promise<void> {
    await del<void>(
      `${ENDPOINTS.walletWithdrawalMethods}/${encodeURIComponent(methodId)}`,
      {},
      'wallet.removeWithdrawalMethod',
    );
  },

  /**
   * Step one of a Razorpay deposit: the server opens an order and records a
   * PENDING deposit against it. Nothing is credited until `razorpayVerify`
   * passes the checkout's signature back.
   */
  async razorpayOrder(req: { accountId: string; currency: string; amount: string }): Promise<RazorpayOrder> {
    const raw = obj(await post<unknown>(ENDPOINTS.walletRazorpayOrder, req, {}, 'wallet.razorpayOrder'));
    return {
      depositId: str(raw.depositId),
      orderId: str(raw.orderId),
      amount: num(raw.amount),
      currency: str(raw.currency, req.currency).toUpperCase(),
      keyId: text(raw.keyId),
    };
  },

  /** Step two: the checkout's three values, exactly as Razorpay returned them. */
  async razorpayVerify(req: { orderId: string; paymentId: string; signature: string }): Promise<void> {
    await post<void>(ENDPOINTS.walletRazorpayVerify, req, {}, 'wallet.razorpayVerify');
  },

  /** Move money between two currency wallets of one account. */
  async convert(req: ConvertRequest): Promise<void> {
    await post<void>(ENDPOINTS.walletConvert, req, {}, 'wallet.convert');
  },

  async transfer(req: TransferRequest): Promise<void> {
    await post<void>(ENDPOINTS.walletTransfers, req, {}, 'wallet.transfer');
  },

  /**
   * The admin's limits on user-to-user transfers. Read so the form can show
   * min, max and the fee before submit; the server enforces them regardless.
   */
  async transferSettings(): Promise<TransferSettings> {
    const raw = obj(await get<unknown>(ENDPOINTS.walletTransferUserSettings, {}, 'wallet.transferSettings'));
    return {
      enabled: raw.enabled !== false,
      min: num(raw.min),
      max: num(raw.max),
      feePercent: num(raw.feePercent),
    };
  },

  /**
   * Find a recipient by their public User ID ONLY (`by: 'uid'`) — the web's
   * picker, which never matches on email or name.
   */
  async searchRecipients(query: string, limit = 8): Promise<Recipient[]> {
    const body = await get<unknown>(
      ENDPOINTS.walletRecipients,
      { params: { q: query, limit, by: 'uid' } },
      'wallet.searchRecipients',
    );
    return rowsOf(body).map(adaptRecipient).filter((r) => r.id !== '');
  },

  async transferToUser(req: TransferToUserRequest): Promise<void> {
    await post<void>(ENDPOINTS.walletTransferUser, req, {}, 'wallet.transferToUser');
  },
};
