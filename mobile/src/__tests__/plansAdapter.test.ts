/**
 * The plans screen showed almost nothing, and two of the reasons were bugs
 * rather than missing design.
 *
 *   1. `featuresOf` tested `Array.isArray(raw.features)` — but `features` on
 *      the Plan schema is an OBJECT of switches (apiAccess, prioritySupport,
 *      feeDiscountPercent …). That branch was never true, and the fallback
 *      looked for four `*Label` fields that do not exist on the schema either.
 *      So every plan rendered with NO bullet points at all. The field an admin
 *      actually writes, `highlights`, was never read.
 *
 *   2. `renewsAt` read `sub.currentPeriodEnd` — a field the API has never
 *      sent. It was always null, so no renewal date was ever shown. The real
 *      fields are `expiresAt` and, for a postpaid plan, `nextBillingAt`.
 *
 * Everything else the catalogue carries — account and device limits, default
 * leverage, the daily withdrawal cap, the fee discount, the postpaid rates —
 * was parsed by nothing and displayed nowhere.
 *
 * The fixtures below are the shapes the SERVER sends, taken from
 * backend/src/models/Subscription.js.
 */
import { plansApi } from '@/api/account.extra.api';
import * as client from '@/api/client';

/** A plan exactly as the Plan schema stores one. */
const SERVER_PLAN = {
  _id: 'p1',
  code: 'premium',
  name: 'Premium',
  description: 'For active traders',
  monthlyPrice: '29.00',
  yearlyPrice: '290.00',
  currency: 'USD',
  sortOrder: 2,
  badge: 'Most Popular',
  highlights: ['20% fee discount', 'API access', 'Priority support'],
  limits: {
    maxAccounts: 5,
    maxDevices: 4,
    defaultLeverage: 200,
    withdrawalDailyLimit: '5000',
  },
  features: {
    feeDiscountPercent: '0.2',
    apiAccess: true,
    prioritySupport: true,
    copyTradingEnabled: true,
    affiliateBonus: '0.05',
    customSupport: false,
    postPaid: false,
    maintenanceFee: false,
  },
};

const SERVER_POSTPAID = {
  _id: 'p2',
  code: 'postpaid',
  name: 'Post Paid',
  monthlyPrice: '0',
  yearlyPrice: '0',
  currency: 'USD',
  sortOrder: 9,
  highlights: ['Pay for what you use'],
  limits: { maxAccounts: null, maxDevices: null, defaultLeverage: 100, withdrawalDailyLimit: null },
  features: { postPaid: true, maintenanceFee: true, feeDiscountPercent: '0' },
  postPaidRates: {
    perDevicePerMonth: '2',
    perAccountPerMonth: '5',
    minimumMonthlyFee: '10',
    currency: 'USD',
  },
};

/** The nth row, asserted to exist — a missing one is a failure, not undefined. */
const at = <T,>(rows: readonly T[], i = 0): T => {
  const row = rows[i];
  if (!row) throw new Error(`expected a row at index ${i}, got ${rows.length}`);
  return row;
};

const mockGet = (body: unknown): jest.SpyInstance =>
  jest.spyOn(client, 'get').mockResolvedValue(body as never);

afterEach(() => {
  jest.restoreAllMocks();
});

describe('plan catalogue', () => {
  it('reads the bullets an admin actually wrote', async () => {
    // `highlights` is the field the schema calls "Display in pricing page UI".
    mockGet({ plans: [SERVER_PLAN] });
    const plan = at(await plansApi.list());
    expect(plan.features).toEqual(['20% fee discount', 'API access', 'Priority support']);
  });

  it('does not mistake the features OBJECT for a bullet list', async () => {
    // The old code tested Array.isArray on this and fell through to nothing.
    mockGet({ plans: [SERVER_PLAN] });
    const plan = at(await plansApi.list());
    expect(plan.features.length).toBeGreaterThan(0);
    expect(plan.features).not.toContain('true');
    expect(plan.features.some((f) => f.includes('[object'))).toBe(false);
  });

  it('still accepts an older catalogue that used a features ARRAY', async () => {
    mockGet({ plans: [{ ...SERVER_PLAN, highlights: undefined, features: ['Legacy bullet'] }] });
    const plan = at(await plansApi.list());
    expect(plan.features).toEqual(['Legacy bullet']);
  });

  it('carries both prices, so a yearly option can be offered', async () => {
    mockGet({ plans: [SERVER_PLAN] });
    const plan = at(await plansApi.list());
    expect(plan.price).toBe(29);
    expect(plan.yearlyPrice).toBe(290);
  });

  it('parses every limit, and keeps null meaning UNLIMITED', async () => {
    mockGet({ plans: [SERVER_PLAN, SERVER_POSTPAID] });
    const rows = await plansApi.list();
    const premium = at(rows, 0);
    const postpaid = at(rows, 1);

    expect(premium.limits).toEqual({
      maxAccounts: 5,
      maxDevices: 4,
      defaultLeverage: 200,
      withdrawalDailyLimit: '5000',
    });
    // null is unlimited on this schema — rendering it as 0 would read as
    // "none allowed", which is the opposite.
    expect(postpaid.limits.maxAccounts).toBeNull();
    expect(postpaid.limits.maxDevices).toBeNull();
  });

  it('parses the perks, including the fee discount that decides upgrades', async () => {
    mockGet({ plans: [SERVER_PLAN] });
    const plan = at(await plansApi.list());
    expect(plan.perks.feeDiscountPercent).toBe(0.2);
    expect(plan.perks.apiAccess).toBe(true);
    expect(plan.perks.prioritySupport).toBe(true);
    expect(plan.perks.copyTradingEnabled).toBe(true);
    expect(plan.perks.customSupport).toBe(false);
    expect(plan.perks.affiliateBonus).toBe(0.05);
  });

  it('parses postpaid rates only for a postpaid plan', async () => {
    mockGet({ plans: [SERVER_PLAN, SERVER_POSTPAID] });
    const rows = await plansApi.list();
    const premium = at(rows, 0);
    const postpaid = at(rows, 1);

    expect(premium.postPaidRates).toBeNull();
    expect(postpaid.perks.postPaid).toBe(true);
    expect(postpaid.postPaidRates).toEqual({
      perDevicePerMonth: 2,
      perAccountPerMonth: 5,
      minimumMonthlyFee: 10,
      currency: 'USD',
    });
  });

  it('treats a "Most Popular" badge as popular', async () => {
    mockGet({ plans: [SERVER_PLAN] });
    const plan = at(await plansApi.list());
    expect(plan.isPopular).toBe(true);
    expect(plan.badge).toBe('Most Popular');
  });

  it('survives a plan with nothing but a name', async () => {
    // The catalogue is admin-edited and has changed shape before. A card that
    // renders three of five fields beats a screen that throws.
    mockGet({ plans: [{ _id: 'x', name: 'Bare' }] });
    const plan = at(await plansApi.list());
    expect(plan.name).toBe('Bare');
    expect(plan.features).toEqual([]);
    expect(plan.limits.maxAccounts).toBeNull();
    expect(plan.perks.apiAccess).toBe(false);
    expect(plan.postPaidRates).toBeNull();
  });
});

describe('my subscription', () => {
  it('reads the renewal date from expiresAt', async () => {
    mockGet({
      subscription: { status: 'ACTIVE', expiresAt: '2026-10-25T00:00:00.000Z', billingCycle: 'MONTHLY' },
      effectivePlan: { code: 'PREMIUM', name: 'Premium' },
      subscriptionWallet: { balance: '50.00', currency: 'USD' },
    });
    const mine = await plansApi.mine();
    expect(mine.renewsAt).toBe('2026-10-25T00:00:00.000Z');
    expect(mine.renewsKind).toBe('expiry');
  });

  it('falls back to nextBillingAt for a postpaid plan', async () => {
    // Postpaid has no expiresAt on purpose: a $0 monthly price would read as
    // lapsed and downgrade the account.
    mockGet({
      subscription: { status: 'ACTIVE', expiresAt: null, nextBillingAt: '2026-11-01T00:00:00.000Z' },
      effectivePlan: { code: 'POSTPAID', name: 'Post Paid' },
      subscriptionWallet: { balance: '5.00', currency: 'USD' },
    });
    const mine = await plansApi.mine();
    expect(mine.renewsAt).toBe('2026-11-01T00:00:00.000Z');
    expect(mine.renewsKind).toBe('billing');
  });

  it('reports no date rather than a wrong one', async () => {
    mockGet({ subscription: {}, effectivePlan: { code: 'FREE', name: 'Free' }, subscriptionWallet: {} });
    const mine = await plansApi.mine();
    expect(mine.renewsAt).toBeNull();
    expect(mine.renewsKind).toBeNull();
  });

  it('FAILS on the old field name — proving the date was always missing', async () => {
    // `currentPeriodEnd` is what the adapter used to read, and the API has
    // never sent it. A server that only sent that would still produce null.
    mockGet({
      subscription: { currentPeriodEnd: '2026-10-25T00:00:00.000Z' },
      effectivePlan: { code: 'PREMIUM', name: 'Premium' },
      subscriptionWallet: {},
    });
    const mine = await plansApi.mine();
    expect(mine.renewsAt).toBeNull();
  });

  it('prefers the EFFECTIVE plan over the one that was bought', async () => {
    // A lapsed payment downgrades what the account can do; showing the plan
    // the trader once bought would explain none of the limits they are hitting.
    mockGet({
      subscription: { planCode: 'PREMIUM', status: 'PAST_DUE' },
      effectivePlan: { code: 'FREE', name: 'Free' },
      subscriptionWallet: { balance: '0.00', currency: 'USD', isLowBalance: true },
    });
    const mine = await plansApi.mine();
    expect(mine.planCode).toBe('FREE');
    expect(mine.status).toBe('PAST_DUE');
    expect(mine.isLowBalance).toBe(true);
  });
});
