/**
 * The app showed "STANDARD" where the web showed whatever the admin named it.
 *
 * `TradingAccount.accountType` is an account-tier CODE. The admin edits that
 * tier's name, badge, fee line, support/instruments/access wording, minimum
 * deposit and leverage cap without a deploy, and the web client reads all of
 * it from /api/account-plans. The app read none of it and printed the code —
 * in the account switcher, in the card heading, and in the "Account type" row.
 *
 * So a rename an operator made was visible on one client and not the other,
 * and nothing about the app said which was out of date.
 *
 * This is presentation only. Fees, leverage caps and deposit minimums are
 * enforced server-side; nothing here decides anything, which is exactly why a
 * missing or stale tier must degrade to showing the code rather than blocking
 * a screen.
 */
import fs from 'fs';
import path from 'path';

import { accountApi } from '@/api/account.api';
import * as client from '@/api/client';
import { accountLabel, planFor } from '@/store/accountStore';
import type { AccountPlan, TradingAccount } from '@/types/trading';

const SRC = path.join(__dirname, '..');
const BACKEND = path.join(__dirname, '../../../backend/src');
const read = (p: string): string => fs.readFileSync(path.join(SRC, p), 'utf8');
const readBackend = (p: string): string => fs.readFileSync(path.join(BACKEND, p), 'utf8');

const code = (src: string): string =>
  src
    .split('\n')
    .filter((l) => {
      const t = l.trim();
      return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*');
    })
    .join('\n');

/** The shape /api/account-plans actually returns — raw AccountPlan docs. */
const ROWS = [
  {
    _id: 'p1',
    code: 'STANDARD',
    name: 'Standard',
    description: 'Everyday trading account.',
    minDeposit: 100,
    maxLeverage: 100,
    feeDisplay: '0.005% of trade value',
    supportLabel: 'Standard support',
    instrumentsLabel: 'All instruments',
    accessLabel: '24/7 access',
    badge: '',
    isPopular: false,
    isRecommended: false,
    sortOrder: 1,
    isActive: true,
  },
  {
    _id: 'p2',
    code: 'VIP',
    name: 'VIP',
    // An admin who filled in nothing else — the common case, and the one
    // that used to render blanks or invented defaults.
    minDeposit: null,
    maxLeverage: null,
    badge: 'Best value',
    isPopular: true,
    sortOrder: 0,
  },
];

const account = (over: Partial<TradingAccount> = {}): TradingAccount => ({
  id: 'a1',
  accountNumber: 'TA900',
  accountType: 'STANDARD',
  baseCurrency: 'USD',
  leverage: 100,
  isActive: true,
  isTradingEnabled: true,
  nickname: null,
  ...over,
});

afterEach(() => {
  jest.restoreAllMocks();
});

const load = async (): Promise<AccountPlan[]> => {
  jest.spyOn(client, 'get').mockResolvedValue(ROWS as never);
  return accountApi.accountPlans();
};

describe('reading the admin tier catalogue', () => {
  it('keys tiers by the code an account carries', async () => {
    const plans = await load();
    expect(plans.map((p) => p.code)).toEqual(['STANDARD', 'VIP']);
  });

  it('carries the admin wording through', async () => {
    const [standard] = await load();
    expect(standard).toMatchObject({
      name: 'Standard',
      feeDisplay: '0.005% of trade value',
      supportLabel: 'Standard support',
      instrumentsLabel: 'All instruments',
      accessLabel: '24/7 access',
      minDeposit: 100,
      maxLeverage: 100,
    });
  });

  it('reads an unwritten field as absent, not as a default', async () => {
    // A tier the admin barely filled in must leave rows OUT, not show
    // "Standard support" they never chose.
    const vip = (await load()).find((p) => p.code === 'VIP');
    expect(vip?.supportLabel).toBeNull();
    expect(vip?.feeDisplay).toBeNull();
    expect(vip?.description).toBeNull();
    // An empty string badge is absent too — the admin cleared it.
    expect((await load())[0]?.badge).toBeNull();
    expect(vip?.badge).toBe('Best value');
  });

  it('keeps null leverage as null, because null means UNLIMITED', async () => {
    // Coercing it to 0 would read as "no leverage allowed" — the opposite of
    // what the model says it means.
    const vip = (await load()).find((p) => p.code === 'VIP');
    expect(vip?.maxLeverage).toBeNull();
    expect(vip?.minDeposit).toBeNull();
  });

  it('drops a row with no code, since nothing could ever match it', async () => {
    jest.spyOn(client, 'get').mockResolvedValue([{ name: 'Orphan' }] as never);
    expect(await accountApi.accountPlans()).toEqual([]);
  });

  it('survives an empty catalogue', async () => {
    jest.spyOn(client, 'get').mockResolvedValue(null as never);
    expect(await accountApi.accountPlans()).toEqual([]);
  });
});

describe('what an account is called', () => {
  const byCode = (rows: AccountPlan[]): Record<string, AccountPlan> =>
    Object.fromEntries(rows.map((p) => [p.code, p]));

  it("uses the admin's name instead of the raw code", async () => {
    const plans = byCode(await load());
    // FAILS against the old code, which returned 'STANDARD'.
    expect(accountLabel(account(), plans)).toBe('Standard');
  });

  it("the trader's own nickname still wins", async () => {
    const plans = byCode(await load());
    expect(accountLabel(account({ nickname: 'My scalper' }), plans)).toBe('My scalper');
  });

  it('falls back to the code when the catalogue has not loaded', () => {
    // A label that vanishes when a cosmetic fetch fails is worse than a
    // blunt one.
    expect(accountLabel(account(), {})).toBe('STANDARD');
  });

  it('falls back to the code for a tier that was removed', async () => {
    const plans = byCode(await load());
    expect(accountLabel(account({ accountType: 'LEGACY' }), plans)).toBe('LEGACY');
  });

  it('matches the code case-insensitively', async () => {
    const plans = byCode(await load());
    expect(planFor(plans, account({ accountType: 'standard' }))?.name).toBe('Standard');
  });

  it('says so when there is no account at all', () => {
    expect(accountLabel(null, {})).toBe('No account');
  });
});

describe('the contract with the server', () => {
  it('the public endpoint is still open to any signed-in user', () => {
    const route = readBackend('routes/accountPlans.js');
    expect(route).toContain("router.get('/', authenticate, c.listPublic);");
    // Not behind requireAdmin — the app reads this one.
    expect(route).not.toMatch(/router\.get\('\/',\s*authenticate,\s*requireAdmin/);
  });

  it('it returns ACTIVE tiers only', () => {
    const ctrl = readBackend('controllers/accountPlanController.js');
    expect(ctrl).toContain('accountPlansService.getActiveCached()');
  });

  it('the model still carries every field this reads', () => {
    const model = readBackend('models/AccountPlan.js');
    for (const field of [
      'code', 'name', 'description', 'minDeposit', 'maxLeverage',
      'feeDisplay', 'supportLabel', 'instrumentsLabel', 'accessLabel',
      'badge', 'isPopular', 'isRecommended', 'sortOrder',
    ]) {
      expect({ field, present: model.includes(`${field}:`) }).toEqual({ field, present: true });
    }
  });

  it('an account type really is a plan code', () => {
    // The whole join rests on this. If the server stops resolving
    // accountType through the plan service, the lookup here is meaningless.
    expect(readBackend('controllers/userController.js'))
      .toContain('accountPlansService.getByCode(accountType)');
  });

  it('null maxLeverage still means unlimited on the server', () => {
    expect(readBackend('models/AccountPlan.js'))
      .toMatch(/maxLeverage:.*null.*\/\/ null = unlimited/);
  });
});

describe('the screens', () => {
  it('the switcher no longer prints the raw code', () => {
    const src = code(read('components/accounts/AccountSwitcher.tsx'));
    // FAILS against the old component, which had exactly this.
    expect(src).not.toContain('a.nickname ?? a.accountType');
    expect(src).toContain('accountLabel(a, plans)');
  });

  it('account details shows the tier name in the type row', () => {
    const src = code(read('screens/more/AccountDetailScreen.tsx'));
    expect(src).toContain('plan?.name ?? account.accountType');
  });

  it('and shows the admin wording only where it was written', () => {
    const src = code(read('screens/more/AccountDetailScreen.tsx'));
    for (const field of ['feeDisplay', 'instrumentsLabel', 'supportLabel', 'accessLabel']) {
      expect({ field, guarded: src.includes(`plan.${field} ?`) }).toEqual({ field, guarded: true });
    }
  });

  it('renders Unlimited rather than a number for a null cap', () => {
    const src = code(read('screens/more/AccountDetailScreen.tsx'));
    expect(src).toContain("plan.maxLeverage === null ? 'Unlimited'");
  });

  it('a failed tier fetch does not take the account list down with it', () => {
    // Labels are cosmetic; the list is not.
    const src = code(read('store/accountStore.ts'));
    expect(src).toContain('accountApi.accountPlans().catch(() => null)');
  });

  it('a failed fetch keeps the tiers it already had', () => {
    const src = code(read('store/accountStore.ts'));
    expect(src).toContain('...(plans ? { plans:');
  });

  it('sign-out clears them, like everything else per-user', () => {
    const src = code(read('store/accountStore.ts'));
    expect(src).toMatch(/set\(\{ accounts: \[\], plans: \{\},/);
  });
});
