/**
 * The Account screen showed ONE account.
 *
 * It read `accounts.find((a) => a.id === selectedId)` and rendered that. A
 * trader with three accounts had to switch, come back, switch again to compare
 * them, and the screen called "Account" could not answer "how much do I have
 * in total?" at all.
 *
 * Two things carry real risk in showing all of them, and both are money:
 *
 *   1. PARTITIONING — one `/wallet/balances` response contains every account's
 *      wallet rows. Attributing a row to the wrong account puts one account's
 *      money on another's card.
 *   2. TOTALLING — an INR account and a USD account cannot be added without a
 *      rate, and a single total that silently applied one is a figure no
 *      statement agrees with.
 *
 * Both are tested on numbers below, not on source text.
 */
import fs from 'fs';
import path from 'path';

import { buildBalance } from '@/api/account.api';
import type { AccountBalance } from '@/types/trading';
import { totalsByCurrency } from '@/utils/accountTotals';

const SRC = path.join(__dirname, '..');
const read = (p: string): string => fs.readFileSync(path.join(SRC, p), 'utf8');

/** Source with comment lines stripped — this screen documents its own bug. */
const code = (src: string): string =>
  src
    .split('\n')
    .filter((l) => {
      const t = l.trim();
      return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*');
    })
    .join('\n');

const SCREEN = 'screens/more/AccountDetailScreen.tsx';

/**
 * One response, three accounts — exactly what the server returns.
 *
 * TA-1 holds two wallets, one of them foreign. TA-2 has margin blocked. TA-3
 * belongs to the same user and must not leak into either.
 */
const WALLETS = [
  { accountId: 'TA-1', currency: 'USD', balance: '1000.00', locked: '0' },
  { accountId: 'TA-1', currency: 'INR', balance: '8300.00', locked: '0' },
  { accountId: 'TA-2', currency: 'USD', balance: '500.00', locked: '120.00' },
  { accountId: 'TA-3', currency: 'INR', balance: '41500.00', locked: '1660.00' },
];

const RATE = 83; // INR per USD
const AS_OF = 1_700_000_000_000;

/** What the screen does per card: settled cash, no invented floating P&L. */
const settled = (accountId: string, baseCurrency: string): AccountBalance =>
  buildBalance(accountId, WALLETS, '0', AS_OF, baseCurrency, RATE);

describe('each account gets its own figures from one response', () => {
  it('folds a foreign wallet into the account base and leaves the others alone', () => {
    const a1 = settled('TA-1', 'USD');
    // $1000 + ₹8300/83 = $1100. Not $1000 (dropping the INR row) and not
    // $9300 (adding rupees to dollars).
    expect(a1.balance).toBe('1100.00');
    expect(a1.currency).toBe('USD');
  });

  it('keeps blocked margin with the account that blocked it', () => {
    const a2 = settled('TA-2', 'USD');
    expect(a2.balance).toBe('500.00');
    expect(a2.usedMargin).toBe('120.00');
    expect(a2.freeMargin).toBe('380.00');
  });

  it('does not put one account money on another card', () => {
    // TA-3 is the largest row in the response. If the filter were wrong it
    // would dominate whichever card it leaked into.
    const a1 = settled('TA-1', 'USD');
    const a2 = settled('TA-2', 'USD');
    expect(a1.balance).not.toBe('1600.00');
    expect(a2.balance).not.toBe('1600.00');

    const a3 = settled('TA-3', 'INR');
    expect(a3.balance).toBe('41500.00');
    expect(a3.currency).toBe('INR');
  });

  it('reports settled cash as equity when nothing is floating', () => {
    // '0' floating is passed on purpose: this app has not loaded the other
    // accounts positions, so equity IS the ledger balance and the card labels
    // it "Balance". Anything else would be a number no server computed.
    const a2 = settled('TA-2', 'USD');
    expect(a2.equity).toBe(a2.balance);
    // Carried through verbatim rather than reformatted — the screen hands it
    // the string '0', and that it survives unchanged is the point.
    expect(a2.floatingPnl).toBe('0');
  });
});

describe('totals across accounts', () => {
  const balances = [settled('TA-1', 'USD'), settled('TA-2', 'USD'), settled('TA-3', 'INR')];

  it('adds the accounts that share a currency', () => {
    const totals = totalsByCurrency(balances);
    const usd = totals.find((t) => t.currency === 'USD');
    // 1100 + 500. The rupee account is not in here.
    expect(usd).toEqual({ currency: 'USD', balance: 1600, free: 1480 });
  });

  it('keeps a different currency on its own line', () => {
    const totals = totalsByCurrency(balances);
    const inr = totals.find((t) => t.currency === 'INR');
    expect(inr).toEqual({ currency: 'INR', balance: 41500, free: 39840 });
  });

  it('never merges currencies into one number', () => {
    const totals = totalsByCurrency(balances);
    expect(totals.map((t) => t.currency)).toEqual(['USD', 'INR']);
    // The two tempting wrong answers: raw addition (43100) and a silent
    // conversion (1600 + 41500/83 = 2100). Neither may appear.
    expect(totals.some((t) => t.balance === 43100)).toBe(false);
    expect(totals.some((t) => t.balance === 2100)).toBe(false);
  });

  it('holds two decimals instead of drifting', () => {
    const cents = (v: string): AccountBalance =>
      ({ currency: 'USD', balance: v, freeMargin: v }) as AccountBalance;
    const totals = totalsByCurrency([cents('0.10'), cents('0.20')]);
    expect(totals[0]?.balance).toBe(0.3); // not 0.30000000000000004
  });

  it('is empty rather than zero when nothing has loaded', () => {
    // A confident "$0.00" on a funded account is worse than no row at all.
    expect(totalsByCurrency([])).toEqual([]);
  });

  it('defaults a missing currency instead of opening a blank group', () => {
    const totals = totalsByCurrency([
      { currency: '', balance: '5', freeMargin: '5' } as AccountBalance,
      { currency: 'usd', balance: '5', freeMargin: '5' } as AccountBalance,
    ]);
    expect(totals).toEqual([{ currency: 'USD', balance: 10, free: 10 }]);
  });
});

describe('the screen', () => {
  const src = read(SCREEN);

  it('renders every account, not the selected one', () => {
    // FAILS against the old screen, which had no map over accounts at all.
    expect(code(src)).toContain('accounts.map(');
    expect(code(src)).not.toContain('accounts.find((a) => a.id === selectedId)');
  });

  it('asks for the wallet rows once, not once per account', () => {
    // `/wallet/balances` already returns every row this login owns. A call
    // per card would be N requests for one response we already hold.
    const calls = code(src).match(/accountApi\.wallets\(/g) ?? [];
    expect(calls).toHaveLength(1);
    expect(code(src)).not.toMatch(/accounts\.map[\s\S]{0,200}accountApi\./);
  });

  it('passes no floating P&L for an account whose positions are not loaded', () => {
    expect(code(src)).toContain("buildBalance(a.id, wallets, '0', now, a.baseCurrency, fxRate)");
  });

  it('calls that figure Balance, not Equity', () => {
    // The distinction is the honest part of this screen: only the selected
    // account has its positions, so only it has an equity.
    expect(code(src)).toContain("{isLive ? 'Equity' : 'Balance'}");
  });

  it('says so in words as well, on the card itself', () => {
    expect(src).toMatch(/Floating P&amp;L and equity need this account/);
  });

  it('shows the margin level only where it is real', () => {
    // Margin level is equity/used — without equity it would be a ratio of the
    // wrong numerator. It is rendered under `isLive` only.
    expect(code(src)).toMatch(/isLive \? \([\s\S]{0,400}Margin level/);
  });

  it('counts open positions only for the account whose positions are loaded', () => {
    expect(code(src)).toContain('current && positionsAccountId === a.id');
  });

  it('lets the trader switch from the card', () => {
    expect(code(src)).toContain('selectAccount(a.id)');
  });
});
