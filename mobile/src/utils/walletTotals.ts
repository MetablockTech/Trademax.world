import { toNumber } from '@/utils/decimal';
import { usdInrOr } from '@/services/fxMemory';

/**
 * Roll every wallet row of an account into ONE figure in its base currency.
 *
 * An account can hold more than one currency wallet — an INR-base account
 * funded in USD is ordinary. This client read only the FIRST matching row
 * (`wallets.find(...)`), so on such an account every money figure on the Trade
 * tab came from one arbitrary wallet: balance, equity, used margin, free
 * margin and margin level, all wrong together from a single wrong pick.
 *
 * Anything in a currency we cannot convert is counted AT PAR rather than
 * dropped: a slightly wrong number is recoverable, telling someone their money
 * is not there is not.
 */


export interface WalletRow {
  accountId?: string;
  currency?: string;
  balance?: string;
  locked?: string;
}

export interface WalletTotals {
  balance: number;
  locked: number;
  free: number;
}

export const rollUpWallets = (
  rows: readonly WalletRow[] | undefined,
  options: { accountId?: string; baseCurrency?: string; fxRate?: number } = {},
): WalletTotals => {
  // Only matters when several currencies must be combined; the fallback is
  // services/fxMemory's (the last real rate, else the cold start).
  const rate = usdInrOr(options.fxRate);
  const base = String(options.baseCurrency ?? 'USD').toUpperCase();

  const toBase = (value: string | undefined, ccy: string | undefined): number => {
    const amount = toNumber(value ?? '0');
    const from = String(ccy ?? base).toUpperCase();
    if (from === base) return amount;
    if (from === 'USD' && base === 'INR') return amount * rate;
    if (from === 'INR' && base === 'USD') return amount / rate;
    return amount; // unknown pair — at par, never dropped
  };

  let balance = 0;
  let locked = 0;
  for (const w of rows ?? []) {
    if (options.accountId && String(w.accountId) !== String(options.accountId)) continue;
    balance += toBase(w.balance, w.currency);
    locked += toBase(w.locked, w.currency);
  }
  return { balance, locked, free: balance - locked };
};
