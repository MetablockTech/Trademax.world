import type { AccountBalance } from '@/types/trading';

import { toNumber } from './decimal';

export interface CurrencyTotal {
  currency: string;
  /** Settled cash across every account held in this currency. */
  balance: number;
  /** What is left after blocked margin, across those same accounts. */
  free: number;
}

/**
 * "How much do I have, across all my accounts?" — answered per currency.
 *
 * Deliberately NOT one number. An account in INR and an account in USD cannot
 * be added without a rate, and a single total that quietly applied one would
 * be a figure no statement agrees with: the rate moves, the total moves, and
 * nothing the user can check ever produced it. Two rows that each tie out to a
 * real balance are worth more than one row that ties out to nothing.
 *
 * First-seen order, so the list matches the order the accounts are shown in
 * rather than re-sorting under the user when a rate or a balance changes.
 */
export const totalsByCurrency = (balances: readonly AccountBalance[]): CurrencyTotal[] => {
  const out: CurrencyTotal[] = [];
  const index = new Map<string, CurrencyTotal>();

  for (const b of balances) {
    const currency = String(b.currency || 'USD').toUpperCase();
    let row = index.get(currency);
    if (!row) {
      row = { currency, balance: 0, free: 0 };
      index.set(currency, row);
      out.push(row);
    }
    row.balance += toNumber(b.balance);
    row.free += toNumber(b.freeMargin);
  }

  // Float addition of money strings drifts (0.1 + 0.2). Two decimals is the
  // precision every one of these figures arrived with, so rounding back to it
  // restores the sum rather than approximating it.
  for (const row of out) {
    row.balance = Math.round(row.balance * 100) / 100;
    row.free = Math.round(row.free * 100) / 100;
  }

  return out;
};
