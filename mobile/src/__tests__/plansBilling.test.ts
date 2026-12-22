import fs from 'fs';
import path from 'path';

jest.mock('@/api/client', () => ({ get: jest.fn(), post: jest.fn(), put: jest.fn(), patch: jest.fn(), del: jest.fn() }));

/* eslint-disable import/first */
import { plansApi } from '@/api/account.extra.api';
import { get } from '@/api/client';
import { BILLING_REASONS, BILLING_REASON_LABEL, billingRows, billingStatusTone, isDebit } from '@/utils/billing';
/* eslint-enable import/first */

/**
 * Plans → Billing history — the plan-money rows of the Main Wallet ledger,
 * checked against the reasons and statuses the server's SubscriptionWallet
 * model records.
 */

const MAIN_WALLET = fs.readFileSync(path.join(__dirname, '../../../backend/src/models/SubscriptionWallet.js'), 'utf8').replace(/\r\n/g, '\n');
/** The values of the first `enum: [...]` after `field: {` in the model. */
const serverEnum = (field: string): string[] => {
  const block = MAIN_WALLET.slice(MAIN_WALLET.indexOf(`${field}: {`));
  return (/enum: \[([^\]]+)\]/.exec(block)?.[1]?.match(/'(\w+)'/g) ?? []).map((x) => x.slice(1, -1));
};

describe('billing history', () => {
  it('keeps the plan-money reasons — each one the server records on the Main Wallet — with their labels', () => {
    expect([...BILLING_REASONS]).toEqual(['SUBSCRIPTION_CHARGE', 'RENEWAL', 'REFUND']);
    const server = serverEnum('reason');
    expect(server).toContain('DEPOSIT');
    for (const r of BILLING_REASONS) expect(server).toContain(r);
    expect(BILLING_REASON_LABEL).toEqual({ SUBSCRIPTION_CHARGE: 'Subscription', RENEWAL: 'Renewal', REFUND: 'Refund' });
  });

  it('reads the Main Wallet ledger (limit 100) and shows plan money only — deposits stay on the wallet pages', async () => {
    (get as jest.Mock).mockResolvedValue([
      { _id: 't1', reason: 'subscription_charge', amount: '29.00', currency: 'usd', transactionType: 'DEBIT', status: 'SUCCESS', note: 'Pro — monthly', createdAt: '2026-10-01T00:00:00Z' },
      { _id: 't2', reason: 'DEPOSIT', amount: '100', currency: 'USD', transactionType: 'CREDIT', status: 'SUCCESS' },
      { _id: 't3', reason: 'REFUND', amount: '9.5', currency: 'USD', transactionType: 'CREDIT' },
    ]);
    const all = await plansApi.history();
    expect(get).toHaveBeenCalledWith('/api/subscriptions/history', { params: { limit: 100 } }, 'plans.history');
    const rows = billingRows(all);
    expect(rows.map((r) => [r.id, r.reason, r.currency, r.status])).toEqual([
      ['t1', 'SUBSCRIPTION_CHARGE', 'USD', 'SUCCESS'],
      ['t3', 'REFUND', 'USD', 'SUCCESS'],
    ]);
    expect(rows.map(isDebit)).toEqual([true, false]);
  });

  it('status colours: FAILED red, PENDING amber, the rest green', () => {
    expect(serverEnum('status')).toEqual(['SUCCESS', 'PENDING', 'FAILED']);
    expect(['FAILED', 'PENDING', 'SUCCESS', 'COMPLETED'].map(billingStatusTone)).toEqual(['down', 'warning', 'up', 'up']);
  });
});
