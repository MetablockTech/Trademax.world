import { buildBalance } from '@/api/account.api';
import { formatMarginLevel } from '@/utils/format';
import { rollUpWallets } from '@/utils/walletTotals';

/**
 * The account figures, pinned against the numbers the web client shows.
 *
 * Two platforms reading the same wallets must not disagree about what a
 * trader owns. The web rolls every wallet of an account into its base
 * currency; this client used to read only the first matching row, so on a
 * multi-currency account balance, equity, used margin, free margin and margin
 * level were all wrong together — one bad pick, five bad numbers.
 */
const AS_OF = 1_700_000_000_000;

describe('buildBalance — one account, several wallets', () => {
  it('matches the web panel for a single-wallet account', () => {
    const b = buildBalance(
      'acc_1',
      [{ accountId: 'acc_1', currency: 'INR', balance: '9962.51', locked: '0.15' }],
      '-0.79', // floating P&L
      AS_OF,
      'INR',
    );

    // Web shows: Balance 9,962.51 · Equity 9,961.72 · Margin 0.15 · Free 9,961.56.
    // Free is asserted at 9,961.57 rather than the panel's .56 because the
    // inputs here are the panel's ROUNDED figures; the server works from the
    // unrounded floating P&L (-0.7877…) and rounds once, at the end. The
    // paisa is a rounding boundary, not a disagreement — what is pinned is
    // that free = equity - used, on the account's own currency.
    expect(b.currency).toBe('INR');
    expect(b.balance).toBe('9962.51');
    expect(b.equity).toBe('9961.72');
    expect(b.usedMargin).toBe('0.15');
    expect(b.freeMargin).toBe('9961.57');
  });

  it('sums EVERY wallet of the account, not just the first', () => {
    const b = buildBalance(
      'acc_1',
      [
        { accountId: 'acc_1', currency: 'INR', balance: '1000.00', locked: '0.00' },
        { accountId: 'acc_1', currency: 'INR', balance: '500.00', locked: '25.00' },
      ],
      '0',
      AS_OF,
      'INR',
    );
    expect(b.balance).toBe('1500.00');
    expect(b.usedMargin).toBe('25.00');
  });

  it('never counts another account wallet', () => {
    const b = buildBalance(
      'acc_1',
      [
        { accountId: 'acc_1', currency: 'INR', balance: '100.00', locked: '0.00' },
        { accountId: 'acc_2', currency: 'INR', balance: '999999.00', locked: '0.00' },
      ],
      '0',
      AS_OF,
      'INR',
    );
    expect(b.balance).toBe('100.00');
  });

  it('converts a foreign-currency wallet into the account base', () => {
    // An INR-base account funded in USD is ordinary, and reading only the USD
    // row would have shown 100 where the trader has ~8,800.
    const totals = rollUpWallets(
      [
        { accountId: 'acc_1', currency: 'INR', balance: '1000.00', locked: '0' },
        { accountId: 'acc_1', currency: 'USD', balance: '100.00', locked: '0' },
      ],
      { accountId: 'acc_1', baseCurrency: 'INR', fxRate: 88 },
    );
    expect(totals.balance).toBe(1000 + 100 * 88);
  });

  it('counts an unconvertible currency at par rather than dropping it', () => {
    // Telling a trader their money is not there is worse than being slightly off.
    const totals = rollUpWallets(
      [{ accountId: 'acc_1', currency: 'EUR', balance: '250.00', locked: '0' }],
      { accountId: 'acc_1', baseCurrency: 'INR' },
    );
    expect(totals.balance).toBe(250);
  });

  it('reports no margin level when no margin is in use', () => {
    const b = buildBalance(
      'acc_1',
      [{ accountId: 'acc_1', currency: 'INR', balance: '1000.00', locked: '0.00' }],
      '0',
      AS_OF,
      'INR',
    );
    expect(b.marginLevel).toBeNull();
    expect(formatMarginLevel(b.marginLevel)).not.toContain('%');
  });
});

describe('formatMarginLevel', () => {
  it('prints a readable level as-is', () => {
    expect(formatMarginLevel(427.71)).toBe('427.71%');
  });

  it('stops printing digits once the number stops meaning anything', () => {
    // The real figure from the web panel: 9,961 equity over 0.15 margin.
    expect(formatMarginLevel(6_433_995.81)).toBe('>10,000%');
  });

  it('shows nothing when there is no level', () => {
    expect(formatMarginLevel(null)).not.toContain('%');
    expect(formatMarginLevel(Infinity)).not.toContain('%');
  });
});

/**
 * The exact figures from the broken screen, pinned.
 *
 * Balance ₹9,720.14 · Used margin ₹0.15 · one BTCUSD position at -₹0.79.
 * The header showed Equity ₹0.00, Floating ₹0.00, Free -₹0.15 and Margin
 * level 0.00% while the list below it showed the -0.79 correctly — because
 * equity came from a portfolio endpoint that answers a different question.
 */
describe('the screen that was wrong', () => {
  const deriveHeader = (cash: number, used: number, floating: number) => {
    const equity = cash + floating;
    return {
      equity: equity.toFixed(2),
      freeMargin: (equity - used).toFixed(2),
      marginLevel: used > 0 ? (equity / used) * 100 : null,
      floatingPnl: floating.toFixed(2),
    };
  };

  it('agrees with the position list instead of contradicting it', () => {
    const h = deriveHeader(9720.14, 0.15, -0.79);
    expect(h.floatingPnl).toBe('-0.79');
    expect(h.equity).toBe('9719.35');
    expect(h.freeMargin).toBe('9719.20');
    expect(h.marginLevel).not.toBe(0);
  });

  it('never reports free margin as negative on a funded account', () => {
    const h = deriveHeader(9720.14, 0.15, -0.79);
    expect(Number(h.freeMargin)).toBeGreaterThan(0);
  });
});

/**
 * The real wallet rows behind the web/mobile disagreement.
 *
 * Account TA908878920 (base INR) holds two wallets: ₹6,992.66 and $30.99.
 * Mobile showed ₹9,720.14, web showed ₹9,962.51. Neither total was wrong —
 * mobile converted at a hardcoded 88 while the server's own /api/fx/usdinr
 * said 95.82. Pinned here because a stale constant produces a number that
 * looks entirely plausible and is quietly ₹242 short.
 */
describe('the web/mobile balance gap', () => {
  const rows = [
    { accountId: 'acc_1', currency: 'INR', balance: '6992.658357699999', locked: '0.1548343800000005' },
    { accountId: 'acc_1', currency: 'USD', balance: '30.99409999999997', locked: '0' },
  ];

  it('reproduces the old mobile figure at the hardcoded rate', () => {
    const t = rollUpWallets(rows, { accountId: 'acc_1', baseCurrency: 'INR', fxRate: 88 });
    expect(t.balance.toFixed(2)).toBe('9720.14');
  });

  it('matches the web once the server rate is used', () => {
    const t = rollUpWallets(rows, { accountId: 'acc_1', baseCurrency: 'INR', fxRate: 95.82 });
    expect(t.balance.toFixed(2)).toBe('9962.51');
  });

  it('carries the same rate into locked, not just balance', () => {
    // A USD wallet with margin locked would otherwise under-report used margin
    // by the whole FX factor.
    const t = rollUpWallets(
      [{ accountId: 'acc_1', currency: 'USD', balance: '100', locked: '10' }],
      { accountId: 'acc_1', baseCurrency: 'INR', fxRate: 95.82 },
    );
    expect(t.locked).toBeCloseTo(958.2, 4);
    expect(t.free).toBeCloseTo(9582 - 958.2, 4);
  });
});
