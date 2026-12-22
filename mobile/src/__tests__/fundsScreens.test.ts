/**
 * The Funds views — the rules that live in the screens rather than in the
 * logic module, held still at the source level, the way this suite guards the
 * other screens. Each one is a bug that was found and fixed; the comment says
 * what the screen did before.
 */
import fs from 'fs';
import path from 'path';

import type { HistoryRow } from '@/utils/funds';
import { TYPE_CATEGORIES, filterHistory } from '@/utils/funds';

const SRC = path.join(__dirname, '..');
const read = (p: string): string => fs.readFileSync(path.join(SRC, p), 'utf8').replace(/\r\n/g, '\n');
const code = (src: string): string =>
  src
    .split('\n')
    .filter((l) => {
      const t = l.trim();
      return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*') && !t.startsWith('{/*');
    })
    .join('\n');

describe('the hub', () => {
  const hub = code(read('screens/funds/FundsScreen.tsx'));

  it('opens a deep-linked view once, then forgets it', () => {
    // Left in the params, coming back to Funds later reopened the old view.
    expect(hub).toContain('navigation.setParams({ view: undefined });');
  });

  it('keeps every form above the keyboard', () => {
    expect(hub).toContain('<KeyboardAvoider>');
  });

  it('shows the Recent Transactions strip under every view but the Overview, as the web does', () => {
    expect(hub).toContain("view !== 'overview' && loaded");
    expect(hub).toContain("onViewAll={view !== 'history' ? () => setView('history') : undefined}");
  });

  it('the old standalone Deposit and Withdraw screens are gone — they are views now', () => {
    const nav = read('navigation/TabNavigator.tsx');
    expect(nav).not.toContain('DepositScreen');
    expect(nav).not.toContain('WithdrawScreen');
    expect(fs.existsSync(path.join(SRC, 'screens/funds/DepositScreen.tsx'))).toBe(false);
    expect(fs.existsSync(path.join(SRC, 'screens/funds/WithdrawScreen.tsx'))).toBe(false);
  });
});

describe('the forms', () => {
  it('a new account keeps the leverage the trader picked across an account reload', () => {
    // The seeding effect was keyed on the plan OBJECT, and every account
    // reload hands the store new objects — so a picked 1:100 snapped back to
    // the tier cap, and Create posted the cap.
    const src = code(read('screens/funds/views/AccountDetailsView.tsx'));
    expect(src).toContain('}, [mode, planCap, planCode, planName]);');
    expect(src).not.toContain('}, [mode, plan]);');
  });

  it("the Main and Bonus wallets' MAX asks for exactly the balance", () => {
    // `toFixed(2)` rounded 12.345 up to 12.35 — more than the wallet holds —
    // and the form then refused its own MAX.
    const src = code(read('components/funds/UserWalletPanels.tsx'));
    expect(src).toContain('setAmount(String(balance))');
    expect(src).not.toContain('balance.toFixed(2)');
  });

  it('the destination picker loads the methods itself when the hub could not', () => {
    // It sat on "Loading methods…" with Continue disabled whenever that one
    // read failed during the hub's load.
    const src = code(read('components/funds/WithdrawalMethods.tsx'));
    expect(src).toContain('if (!loaded) void loadMethods();');
  });

  it("the trading withdraw names the saved method's id, never a typed destination", () => {
    const src = code(read('screens/funds/views/WithdrawView.tsx'));
    expect(src).toContain('<WithdrawalMethodPicker');
    for (const field of ['upiId:', 'bankAccountNumber:', 'cryptoAddress:']) {
      expect({ field, present: src.includes(field) }).toEqual({ field, present: false });
    }
  });
});

describe('history', () => {
  const row = (id: string, date: string): HistoryRow => ({
    id,
    kind: 'deposit',
    date,
    amount: 10,
    currency: 'USD',
    status: 'CONFIRMED',
    type: 'Deposit',
    method: 'UPI',
    receivedFrom: 'UPI ID',
    destination: 'Main Wallet',
    description: 'Deposit via UPI',
    accountId: 'a1',
    ledgerType: null,
    category: 'Deposit',
  });
  const rows = [row('old', '2025-01-15T10:00:00Z'), row('new', '2026-09-20T10:00:00Z')];
  const base = { accountId: 'all', types: TYPE_CATEGORIES, statuses: ['CONFIRMED'], search: '' };

  it('"All Time" ignores the custom dates that are no longer on screen', () => {
    // The shared helper does apply custom dates under 'all' — the web passes
    // them always, so its list stays narrowed after leaving Custom Range.
    const stale = { from: '2026-09-01', to: '2026-09-30' };
    expect(filterHistory(rows, { ...base, range: 'all', custom: stale }).map((r) => r.id)).toEqual(['new']);
    // This view clears them unless Custom Range is the choice.
    expect(code(read('screens/funds/views/HistoryView.tsx'))).toContain(
      "custom: range === 'custom' ? effCustom : { from: '', to: '' },",
    );
    expect(filterHistory(rows, { ...base, range: 'all', custom: { from: '', to: '' } }).map((r) => r.id)).toEqual(['old', 'new']);
  });
});
