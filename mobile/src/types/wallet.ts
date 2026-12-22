import type { Decimal } from './market';

/**
 * Money, as this platform records it.
 *
 * Every amount is a Decimal STRING, never a number. The server stores them as
 * strings precisely so a cent is never lost to a float, and parsing one here to
 * render it and then sending it back would undo that on the one screen where it
 * matters most.
 */

/** One currency's holding on one trading account. */
export interface WalletBalance {
  accountId: string;
  currency: string;
  /** Settled cash, including what margin has reserved. */
  balance: Decimal;
  /** Reserved against open orders and positions. Not spendable. */
  locked: Decimal;
  /** balance − locked, computed by the server so both agree. */
  free: Decimal;
}

/**
 * A ledger row.
 *
 * `amount` is SIGNED: positive credits, negative debits. The sign is the
 * server's, not a flag derived from `type` — a correction or a reversal can
 * carry the opposite sign to what its type suggests, and re-deriving it here
 * would show a refund as a charge.
 */
export interface LedgerEntry {
  id: string;
  type: string;
  currency: string;
  amount: Decimal;
  balanceAfter: Decimal;
  /** The server's `note` — "Transfer to 100200", "Demo top-up · 500 INR @ 83". */
  description: string | null;
  accountId: string | null;
  /** The other person on a peer-to-peer transfer, when the server names them. */
  counterparty: string | null;
  createdAt: string;
}

export type DepositStatus = 'PENDING' | 'CONFIRMED' | 'COMPLETED' | 'REJECTED' | 'CANCELLED' | string;

export interface DepositRequest {
  id: string;
  currency: string;
  amount: Decimal;
  method: string;
  status: DepositStatus;
  txReference: string | null;
  note: string | null;
  accountId: string | null;
  senderUpiId: string | null;
  createdAt: string;
}

export type WithdrawalStatus = 'PENDING' | 'APPROVED' | 'PROCESSING' | 'COMPLETED' | 'REJECTED' | 'CANCELLED' | string;

export interface WithdrawalRequest {
  id: string;
  currency: string;
  amount: Decimal;
  method: string;
  status: WithdrawalStatus;
  accountId: string | null;
  /** The server's masked summary of where it went — "HDFC ****1234 (verified)". */
  destination: string | null;
  upiId: string | null;
  note: string | null;
  createdAt: string;
}

/** A saved payout destination. Registered once, verified, then reused. */
export interface WithdrawalMethod {
  id: string;
  type: string;
  status: string;
  /** The trader's own name for it, or the masked destination when unnamed. */
  label: string | null;
  /** Always masked by the server — the app never holds a full account number. */
  masked: string | null;
  /** Why an admin refused it; only on a REJECTED row. */
  rejectionReason: string | null;
  createdAt: string | null;
}

/** One "Pay to these details" line, as the web lays it out. */
export interface PayToRow {
  label: string;
  value: string;
  /** Whether the web offers a Copy button on it. */
  copy: boolean;
}

/**
 * One payment rail, as the admin configured it.
 *
 * Deposit and withdrawal are SEPARATE switches on the same rail, because
 * money in and money out are separate decisions: an admin who stops accepting
 * crypto deposits has not refused to pay anyone out.
 *
 * Both default to ON when absent, so a settings document written before these
 * flags existed does not silently close every rail.
 */
export interface PaymentRail {
  /** The fixed rail's code (UPI, BANK…), or a custom rail's label — what is posted as `method`. */
  id: string;
  label: string;
  depositEnabled: boolean;
  withdrawalEnabled: boolean;
  /** This rail's own "Pay to" rows, blanks already dropped — never another rail's. */
  rows: PayToRow[];
  /** The admin's free-text instructions under the rows. */
  note: string | null;
  /** An uploaded QR code: a data: or https: image URL. */
  qr: string | null;
  /** A custom rail's own minimum, as the admin set it. Null on the fixed rails. */
  min: number | null;
  emoji: string | null;
  custom: boolean;
}

/** The Main Wallet — the web's name for the subscription wallet. */
export interface MainWallet {
  balance: Decimal;
  currency: string;
  autoRenew: boolean;
  gracePeriodDays: number;
  lowBalanceThreshold: Decimal;
  isLowBalance: boolean;
  updatedAt: string | null;
}

/** Referral and partner earnings land here. It is withdrawn from, never deposited into. */
export interface BonusWallet {
  balance: Decimal;
  currency: string;
  totalEarnings: Decimal;
  totalReferralEarnings: Decimal;
  totalPartnerEarnings: Decimal;
  totalRevenueShare: Decimal;
  totalBonusRewards: Decimal;
}

/** One credit or debit on the Main or Bonus wallet. */
export interface WalletTxn {
  id: string;
  /** CREDIT | DEBIT | REFUND. */
  transactionType: string;
  /** DEPOSIT, PLAN_PURCHASE, REFERRAL_COMMISSION… */
  reason: string;
  note: string | null;
  planCode: string | null;
  billingCycle: string | null;
  amount: Decimal;
  balanceAfter: Decimal | null;
  status: string;
  createdAt: string;
}

/** The admin's limits on sending money to another user. */
export interface TransferSettings {
  enabled: boolean;
  /** 0 means no minimum. */
  min: number;
  /** 0 means no maximum. */
  max: number;
  feePercent: number;
}

/** A user found by their public User ID. */
export interface Recipient {
  id: string;
  name: string;
  email: string | null;
  userUid: string | null;
  avatarUrl: string | null;
}

/** What POST /wallet/razorpay/order answers. */
export interface RazorpayOrder {
  depositId: string;
  orderId: string;
  amount: number;
  currency: string;
  /**
   * The PUBLIC checkout key. Absent when the server has no Razorpay account
   * configured — it then runs a mock provider, and no real checkout exists
   * to open.
   */
  keyId: string | null;
}
