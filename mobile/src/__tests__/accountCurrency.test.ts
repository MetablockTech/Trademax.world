/**
 * Account money on mobile is USD, and nothing hardcodes a rupee.
 *
 * The currency bug this guards against took three shapes on this platform: a
 * helper literally named `usd` that emitted rupees, a shared formatter that
 * led with ₹ regardless of the source currency, and a dashboard that
 * defaulted an account to INR — so one balance printed as two numbers that
 * drifted apart as the rate moved, and the deposit screen disagreed with the
 * withdrawal screen.
 *
 * Mobile never had that. These tests exist to keep it that way: they are a
 * regression guard, not a fix. Each one names the exact shape the bug took,
 * so reintroducing it here fails rather than shipping.
 *
 * THE CARVE-OUT, which is the part worth getting right: an instrument's own
 * quote is not account money. An NSE stock or a NIFTY option is genuinely
 * priced in rupees — that option really does cost ₹120, not $120. Mobile's
 * `formatPrice` takes no currency at all and emits a bare number, so there is
 * nothing to convert; if a currency is ever added to it, it must be the
 * instrument's, never the account's.
 */
import fs from 'fs';
import path from 'path';

import {
  currencySymbol,
  formatMoney,
  formatPrice,
  formatSignedMoney,
  groupThousands,
} from '@/utils/format';
import { rollUpWallets } from '@/utils/walletTotals';
import { selectCurrency } from '@/store/accountStore';

/** The store's state type is not exported; take it from the selector. */
type AccountState = Parameters<typeof selectCurrency>[0];

const SRC = path.join(__dirname, '..');
const read = (p: string): string => fs.readFileSync(path.join(SRC, p), 'utf8');

/** Every screen and component file, for the source-level guards. */
function uiFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === '__tests__') continue;
        walk(full);
      } else if (/\.tsx?$/.test(entry.name)) {
        out.push(full);
      }
    }
  };
  walk(path.join(SRC, 'screens'));
  walk(path.join(SRC, 'components'));
  return out;
}

describe('account money is USD by default', () => {
  it('formats in USD when no currency is given', () => {
    expect(formatMoney(1234.5)).toBe('$1,234.50');
    expect(formatMoney(0)).toBe('$0.00');
  });

  it('groups in threes, not lakhs and crores', () => {
    // Grouping en-IN (12,34,567.89) is right for rupees and wrong for
    // dollars — the old shared formatter's mistake.
    expect(groupThousands('1234567.89')).toBe('1,234,567.89');
    expect(formatMoney(1234567.89)).toBe('$1,234,567.89');
    expect(formatMoney(1234567.89)).not.toBe('$12,34,567.89');
  });

  it('signs a gain and leaves zero unsigned', () => {
    expect(formatSignedMoney(10.5)).toBe('+$10.50');
    expect(formatSignedMoney(-10.5)).toBe('-$10.50');
    // "+$0.00" reads as a gain that rounded away, which is a different thing
    // from a position that has not moved.
    expect(formatSignedMoney(0)).toBe('$0.00');
  });

  it('falls back to USD when the account has no currency at all', () => {
    const state = { balance: null, accounts: [], selectedId: null } as unknown as AccountState;
    expect(selectCurrency(state)).toBe('USD');
  });

  it('still reports an account that really is in another currency', () => {
    // A legacy INR account is a real INR figure — it must be shown as one,
    // not relabelled. The server-side consolidation is what moves it.
    const state = {
      balance: null,
      accounts: [{ id: 'a1', baseCurrency: 'INR' }],
      selectedId: 'a1',
    } as unknown as AccountState;
    expect(selectCurrency(state)).toBe('INR');
    expect(formatMoney(100, 'INR')).toBe('₹100.00');
  });

  it('rolls wallets up into USD unless told otherwise', () => {
    const rows = [
      { accountId: 'a1', currency: 'USD', balance: '100.00', locked: '0' },
      { accountId: 'a1', currency: 'INR', balance: '8800.00', locked: '0' },
    ];
    const totals = rollUpWallets(rows, { accountId: 'a1', fxRate: 88 });
    // 100 + (8800 / 88) = 200
    expect(totals.balance).toBeCloseTo(200, 2);
  });
});

describe('the carve-out — instrument prices are not account money', () => {
  it('formatPrice emits a bare number with no currency of its own', () => {
    // So there is nothing for an account currency to override. If a currency
    // is ever added here it must be the INSTRUMENT's: a NIFTY option really
    // does cost ₹120, and converting it would misprice the whole F&O surface.
    expect(formatPrice('1234.5', 2)).toBe('1234.50');
    expect(formatPrice(120, 2)).toBe('120.00');
  });

  it('currencySymbol is a lookup, not a policy', () => {
    expect(currencySymbol('USD')).toBe('$');
    expect(currencySymbol('INR')).toBe('₹');
    expect(currencySymbol('usd')).toBe('$');
  });
});

describe('regression guards — the shapes the bug took', () => {
  it('no screen or component hardcodes a rupee sign', () => {
    const offenders = uiFiles().filter((f) => fs.readFileSync(f, 'utf8').includes('₹'));
    expect(offenders.map((f) => path.relative(SRC, f))).toEqual([]);
  });

  it('no screen passes a literal currency into a money formatter', () => {
    // `formatMoney(x, 'INR')` is how a page ends up disagreeing with the one
    // next to it. The currency always comes from the account.
    const literal = /format(Signed)?Money\([^,)]+,\s*['"][A-Z]{3}['"]/;
    const offenders = uiFiles().filter((f) => literal.test(fs.readFileSync(f, 'utf8')));
    expect(offenders.map((f) => path.relative(SRC, f))).toEqual([]);
  });

  it('no file multiplies by a rate and prints a currency symbol', () => {
    // The exact shape of `const usd = (v) => `₹${fmtNum(v * inrRate, 2)}``.
    const convertAndPrint = /[₹$]\$\{[^}]*\*\s*(rate|fxRate|inrRate)/;
    const offenders = uiFiles().filter((f) => convertAndPrint.test(fs.readFileSync(f, 'utf8')));
    expect(offenders.map((f) => path.relative(SRC, f))).toEqual([]);
  });

  it('every currency fallback in the app is USD', () => {
    const src = read('store/accountStore.ts');
    expect(src).toContain("?? 'USD'");
    expect(src).not.toContain("?? 'INR'");
    expect(read('utils/format.ts')).toContain("currency = 'USD'");
    expect(read('utils/walletTotals.ts')).toContain("options.baseCurrency ?? 'USD'");
  });
});
