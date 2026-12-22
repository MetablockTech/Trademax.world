import type { BillingRecord } from '@/types/account';

/**
 * Plans → Billing history. The Main Wallet
 * ledger holds deposits and withdrawals too; those live on the wallet pages,
 * so Plans keeps to plan money only: charges, renewals and refunds.
 */
export const BILLING_REASONS: ReadonlySet<string> = new Set(['SUBSCRIPTION_CHARGE', 'RENEWAL', 'REFUND']);

export const BILLING_REASON_LABEL: Record<string, string> = {
  SUBSCRIPTION_CHARGE: 'Subscription',
  RENEWAL: 'Renewal',
  REFUND: 'Refund',
};

export const billingRows = (history: readonly BillingRecord[]): BillingRecord[] =>
  history.filter((r) => BILLING_REASONS.has(r.reason));

/** A debit is money out (−), anything else money in (+) — as the web signs it. */
export const isDebit = (r: Pick<BillingRecord, 'transactionType'>): boolean => r.transactionType === 'DEBIT';

export type BillingTone = 'down' | 'warning' | 'up';

/** FAILED red, PENDING amber, everything else (SUCCESS, COMPLETED…) green. */
export const billingStatusTone = (status: string): BillingTone =>
  status === 'FAILED' ? 'down' : status === 'PENDING' ? 'warning' : 'up';
