import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { Button } from '@/components/common/Button';
import { DrawerButton } from '@/components/common/DrawerButton';
import { Banner, EmptyState, ErrorView, LoadingView } from '@/components/common/Feedback';
import { LeaderRow } from '@/components/common/LeaderRow';
import { Screen, SectionBand } from '@/components/common/Screen';
import { AppText } from '@/components/common/Text';
import { fontSize, radius, spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import type { MoreStackParamList } from '@/navigation/types';
import { plansApi } from '@/api/account.extra.api';
import type { BillingRecord, MySubscription, Plan } from '@/types/account';
import type { NormalisedError } from '@/types/api';
import { isNormalisedError, normaliseError } from '@/utils/errors';
import { BILLING_REASON_LABEL, billingRows, billingStatusTone, isDebit } from '@/utils/billing';
import { formatDateTime, formatMoney } from '@/utils/format';

type Props = NativeStackScreenProps<MoreStackParamList, 'Plans'>;

type Cycle = 'MONTHLY' | 'YEARLY';

/** dd MMM yyyy — a renewal date reads better than a raw timestamp. */
const longDate = (iso: string | null): string => {
  if (!iso) return '—';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' });
};

/** A limit of `null` is UNLIMITED on this schema, not unknown. */
const limitText = (value: number | null, suffix = ''): string =>
  value === null ? 'Unlimited' : `${value}${suffix}`;

const pct = (fraction: number): string => `${Math.round(fraction * 100)}%`;

/**
 * Plans & pricing.
 *
 * Held in local state rather than a store: nothing else in the app reads the
 * plan catalogue, and a store would be a second place for it to go stale. The
 * CURRENT plan is the exception that matters — it is read from
 * /subscriptions/me, which reports the EFFECTIVE plan, so a lapsed payment
 * shows the tier the account actually has rather than the one it bought.
 *
 * The catalogue carries far more than a name and a price: per-plan account and
 * device limits, a default leverage, a daily withdrawal cap, a fee discount,
 * API access, priority support — and, for a postpaid tier, the
 * per-device and per-account rates that produce its monthly bill. All of it
 * used to be dropped on the floor. A plan a trader cannot compare is a plan
 * they cannot choose, and the one figure that decides most upgrades — the fee
 * discount — was nowhere on the screen.
 */
export const PlansScreen = (_props: Props): React.JSX.Element => {
  const { colors } = useTheme();

  const [plans, setPlans] = useState<Plan[]>([]);
  const [mine, setMine] = useState<MySubscription | null>(null);
  const [cycle, setCycle] = useState<Cycle>('MONTHLY');
  const [openCode, setOpenCode] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyCode, setBusyCode] = useState<string | null>(null);
  const [error, setError] = useState<NormalisedError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** Plan charges, renewals and refunds (Plans.jsx Billing history). */
  const [billing, setBilling] = useState<BillingRecord[]>([]);

  const load = useCallback(async (refresh = false): Promise<void> => {
    if (refresh) setRefreshing(true);
    // allSettled: the catalogue and the subscription are independent, and a
    // trader who cannot load their own subscription should still see what is
    // on offer.
    const [list, sub, history] = await Promise.allSettled([plansApi.list(), plansApi.mine(), plansApi.history()]);

    if (list.status === 'fulfilled') setPlans(list.value);
    if (sub.status === 'fulfilled') setMine(sub.value);
    // Billing history is non-fatal, as on the web: a failure keeps what was shown.
    if (history.status === 'fulfilled') setBilling(billingRows(history.value));

    const failure = list.status === 'rejected' ? list.reason : null;
    setError(
      failure ? (isNormalisedError(failure) ? failure : normaliseError(failure, 'plans.load')) : null,
    );
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // The trader's own plan first, then the ladder as the admin ordered it.
  const ordered = useMemo(() => {
    const rank = (p: Plan): number => (p.code === mine?.planCode ? -1 : p.sortOrder);
    return [...plans].sort((a, b) => rank(a) - rank(b));
  }, [plans, mine?.planCode]);

  /** Only offer the yearly toggle when a plan is actually sold that way. */
  const hasYearly = useMemo(
    () => plans.some((p) => p.yearlyPrice !== null && p.yearlyPrice > 0),
    [plans],
  );
  useEffect(() => {
    if (!hasYearly && cycle === 'YEARLY') setCycle('MONTHLY');
  }, [hasYearly, cycle]);

  const onSubscribe = useCallback(
    async (plan: Plan): Promise<void> => {
      setBusyCode(plan.code);
      setError(null);
      setNotice(null);
      try {
        await plansApi.subscribe(plan.code, cycle);
        setNotice(`You are on ${plan.name}.`);
        await load(true);
      } catch (e) {
        setError(isNormalisedError(e) ? e : normaliseError(e, 'plans.subscribe'));
      } finally {
        setBusyCode(null);
      }
    },
    [cycle, load],
  );

  const onCancel = useCallback(async (): Promise<void> => {
    setBusyCode('__cancel__');
    setError(null);
    setNotice(null);
    try {
      await plansApi.cancel();
      setNotice('Subscription cancelled. It stays active until the period ends.');
      await load(true);
    } catch (e) {
      setError(isNormalisedError(e) ? e : normaliseError(e, 'plans.cancel'));
    } finally {
      setBusyCode(null);
    }
  }, [load]);

  if (loading) {
    return (
      <Screen>
        <PlansHeader />
        <LoadingView label="Loading plans" />
      </Screen>
    );
  }

  return (
    <Screen>
      <PlansHeader subtitle={mine?.planName ? `You are on ${mine.planName}` : 'Compare account tiers'} />

      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => void load(true)} tintColor={colors.accent} />
        }
      >
        {error ? <Banner message={error.message} tone="danger" /> : null}
        {notice ? <Banner message={notice} tone="info" /> : null}

        {/* ── What the account is on TODAY ─────────────────────────── */}
        {mine ? (
          <>
            <SectionBand title="Your plan" note={mine.status ?? undefined} />
            <View style={[styles.current, { backgroundColor: colors.surface, borderBottomColor: colors.border }]}>
              <View style={styles.currentTop}>
                <AppText variant="display" weight="700">
                  {mine.planName ?? mine.planCode ?? 'No plan'}
                </AppText>
                {mine.cancelAtPeriodEnd ? (
                  <View style={[styles.chip, { borderColor: colors.warning }]}>
                    <AppText style={styles.chipText} tone="warning" weight="700" uppercase>
                      Ending
                    </AppText>
                  </View>
                ) : null}
              </View>

              <View style={styles.currentRows}>
                {/* Named for what it IS. An expiry is the date access ends; a
                    billing date is the date money is taken. A postpaid plan
                    has only the second, and calling both "Renews" hides
                    which one a trader is looking at. */}
                {mine.renewsAt ? (
                  <LeaderRow
                    label={mine.renewsKind === 'billing' ? 'Next bill' : 'Renews'}
                    value={longDate(mine.renewsAt)}
                  />
                ) : null}
                {mine.billingCycle ? (
                  <LeaderRow label="Billing" value={mine.billingCycle.toLowerCase()} />
                ) : null}
                {mine.walletBalance !== null ? (
                  <LeaderRow
                    label="Billing wallet"
                    value={formatMoney(mine.walletBalance, mine.walletCurrency)}
                    tint={mine.isLowBalance ? colors.warning : undefined}
                  />
                ) : null}
                <LeaderRow label="Auto-renew" value={mine.autoRenew ? 'On' : 'Off'} />
              </View>

              {/* Said because it is the thing that silently downgrades an
                  account: plans bill from the main wallet, and a low balance
                  is what turns into "why can't I open another account?". */}
              {mine.isLowBalance ? (
                <AppText variant="micro" tone="warning" style={styles.currentNote}>
                  This wallet is low. Plans are billed from it — top it up before the next renewal or
                  the plan lapses.
                </AppText>
              ) : null}

              {mine.planCode ? (
                <View style={styles.currentAction}>
                  <Button
                    label="Cancel subscription"
                    variant="secondary"
                    size="sm"
                    onPress={() => void onCancel()}
                    loading={busyCode === '__cancel__'}
                    disabled={busyCode !== null}
                  />
                </View>
              ) : null}
            </View>
          </>
        ) : null}

        {/* ── The ladder ───────────────────────────────────────────── */}
        <SectionBand
          title="Plans"
          note={plans.length ? `${plans.length} available` : undefined}
        />

        {hasYearly ? (
          <View style={[styles.cycleRow, { borderBottomColor: colors.border }]}>
            {(['MONTHLY', 'YEARLY'] as const).map((c) => {
              const active = c === cycle;
              return (
                <Pressable
                  key={c}
                  onPress={() => setCycle(c)}
                  android_ripple={{ color: colors.surfaceSunken }}
                  style={[
                    styles.cycleTab,
                    {
                      backgroundColor: active ? colors.accentSoft : 'transparent',
                      borderColor: active ? colors.accent : colors.border,
                    },
                  ]}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                >
                  <AppText
                    style={styles.cycleLabel}
                    tone={active ? 'accent' : 'secondary'}
                    weight="700"
                    uppercase
                  >
                    {c === 'MONTHLY' ? 'Monthly' : 'Yearly'}
                  </AppText>
                </Pressable>
              );
            })}
          </View>
        ) : null}

        {plans.length === 0 ? (
          error ? (
            <ErrorView error={error} onRetry={() => void load(true)} />
          ) : (
            <EmptyState
              title="No plans published"
              message="Nothing is on offer right now. Your current account tier is unaffected."
            />
          )
        ) : (
          ordered.map((plan) => (
            <PlanCard
              key={plan.id || plan.code}
              plan={plan}
              cycle={cycle}
              current={mine?.planCode === plan.code}
              expanded={openCode === plan.code}
              onToggle={() => setOpenCode(openCode === plan.code ? null : plan.code)}
              onChoose={() => void onSubscribe(plan)}
              busy={busyCode === plan.code}
              disabled={busyCode !== null}
            />
          ))
        )}

        {/* ── Billing history — plan charges, renewals & refunds ──────── */}
        <SectionBand
          title="Billing history"
          note={billing.length ? `${billing.length} record${billing.length === 1 ? '' : 's'}` : undefined}
        />
        {billing.length === 0 ? (
          <AppText variant="caption" tone="tertiary" style={styles.billingEmpty}>
            No billing history yet. Your plan charges and renewals will appear here.
          </AppText>
        ) : (
          billing.map((r) => {
            const tone = billingStatusTone(r.status);
            return (
              <View key={r.id} style={[styles.billingRow, { backgroundColor: colors.surface, borderBottomColor: colors.border }]}>
                <View style={styles.billingText}>
                  <AppText variant="label" weight="700">
                    {BILLING_REASON_LABEL[r.reason] ?? r.reason}
                  </AppText>
                  {r.note ? (
                    <AppText variant="caption" tone="secondary">
                      {r.note}
                    </AppText>
                  ) : null}
                  <AppText variant="micro" tone="tertiary" numeric>
                    {r.createdAt ? formatDateTime(r.createdAt) : '—'}
                  </AppText>
                </View>
                <View style={styles.billingAmount}>
                  <AppText variant="label" numeric weight="700" tone={isDebit(r) ? 'down' : 'up'}>
                    {`${isDebit(r) ? '−' : '+'}${formatMoney(r.amount, r.currency)}`}
                  </AppText>
                  <AppText variant="micro" weight="700" tone={tone === 'warning' ? 'warning' : tone} uppercase>
                    {r.status}
                  </AppText>
                </View>
              </View>
            );
          })
        )}

        <AppText variant="micro" tone="tertiary" style={styles.footNote}>
          Plans are billed from your main wallet. The bonus wallet is never used for a subscription.
        </AppText>
      </ScrollView>
    </Screen>
  );
};

const PlansHeader = ({ subtitle }: { subtitle?: string }): React.JSX.Element => {
  const { colors } = useTheme();
  return (
    <View style={[styles.header, { borderBottomColor: colors.border }]}>
      <DrawerButton />
      <View style={styles.headerText}>
        <AppText variant="title">Plans &amp; Pricing</AppText>
        <AppText variant="caption" tone="tertiary" numberOfLines={1}>
          {subtitle ?? 'Compare account tiers'}
        </AppText>
      </View>
    </View>
  );
};

/**
 * One tier.
 *
 * Collapsed it answers "what does it cost and what is the headline?"; opened,
 * every limit and perk the catalogue carries. Collapsed by default because a
 * ladder of five fully-expanded tiers is a page nobody reads — and the point
 * of this screen is comparison, which needs the prices adjacent.
 */
const PlanCard = ({
  plan,
  cycle,
  current,
  expanded,
  onToggle,
  onChoose,
  busy,
  disabled,
}: {
  plan: Plan;
  cycle: Cycle;
  current: boolean;
  expanded: boolean;
  onToggle: () => void;
  onChoose: () => void;
  busy: boolean;
  disabled: boolean;
}): React.JSX.Element => {
  const { colors } = useTheme();

  const yearly = cycle === 'YEARLY' && plan.yearlyPrice !== null && plan.yearlyPrice > 0;
  const shown = yearly ? plan.yearlyPrice : plan.price;
  const per = yearly ? '/year' : '/month';

  /**
   * What a year costs monthly, when a year is cheaper than twelve months.
   *
   * Only shown when it is actually a saving — a "save 0%" badge on a plan
   * priced the same either way is an advert, not information.
   */
  const saving = useMemo(() => {
    const m = plan.price;
    const y = plan.yearlyPrice;
    if (!m || !y || m <= 0 || y <= 0) return null;
    const full = m * 12;
    if (y >= full) return null;
    return Math.round(((full - y) / full) * 100);
  }, [plan.price, plan.yearlyPrice]);

  const rates = plan.postPaidRates;
  const perks = plan.perks;

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: colors.surface,
          borderColor: current ? colors.accent : plan.isPopular ? colors.borderStrong : colors.border,
          borderWidth: current || plan.isPopular ? 1 : StyleSheet.hairlineWidth,
        },
      ]}
    >
      <Pressable
        onPress={onToggle}
        android_ripple={{ color: colors.surfaceSunken }}
        style={styles.cardHead}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={`${plan.name}. ${expanded ? 'Hide' : 'Show'} what it includes.`}
      >
        <View style={styles.cardTitle}>
          <View style={styles.nameRow}>
            <AppText variant="heading" weight="700" numberOfLines={1}>
              {plan.name}
            </AppText>
            {current ? (
              <View style={[styles.chip, { borderColor: colors.accent, backgroundColor: colors.accentSoft }]}>
                <AppText style={styles.chipText} tone="accent" weight="700" uppercase>
                  Current
                </AppText>
              </View>
            ) : plan.badge ? (
              <View style={[styles.chip, { borderColor: colors.borderStrong }]}>
                <AppText style={styles.chipText} tone="secondary" weight="700" uppercase>
                  {plan.badge}
                </AppText>
              </View>
            ) : null}
          </View>

          {plan.description ? (
            <AppText variant="caption" tone="tertiary" numberOfLines={2}>
              {plan.description}
            </AppText>
          ) : null}
        </View>

        <View style={styles.priceBlock}>
          {/* A postpaid tier has no up-front price. Printing $0.00 would say
              it is free, which is the opposite of what it is. */}
          {perks.postPaid ? (
            <AppText style={styles.priceUsage} tone="accent" weight="700">
              Usage
            </AppText>
          ) : (
            <>
              <AppText variant="title" numeric weight="700">
                {shown === null ? '—' : formatMoney(shown, plan.currency)}
              </AppText>
              {shown !== null && shown > 0 ? (
                <AppText variant="micro" tone="tertiary">
                  {per}
                </AppText>
              ) : null}
            </>
          )}
          {yearly && saving !== null ? (
            <AppText variant="micro" tone="up" weight="700">
              save {saving}%
            </AppText>
          ) : null}
        </View>
      </Pressable>

      {/* Headline bullets stay visible — they are the reason to open the rest. */}
      {plan.features.length > 0 ? (
        <View style={styles.bullets}>
          {plan.features.slice(0, expanded ? plan.features.length : 3).map((f, i) => (
            <View key={`${plan.code}-h${i}`} style={styles.bullet}>
              <AppText style={[styles.tick, { color: colors.accent }]} weight="700">
                ✓
              </AppText>
              <AppText variant="caption" tone="secondary" style={styles.bulletText}>
                {f}
              </AppText>
            </View>
          ))}
        </View>
      ) : null}

      {expanded ? (
        <View style={[styles.detail, { borderTopColor: colors.border }]}>
          <AppText variant="micro" tone="tertiary" uppercase style={styles.detailTitle}>
            Limits
          </AppText>
          <LeaderRow label="Trading accounts" value={limitText(plan.limits.maxAccounts)} />
          <LeaderRow label="Devices" value={limitText(plan.limits.maxDevices)} />
          <LeaderRow
            label="Default leverage"
            value={plan.limits.defaultLeverage === null ? '—' : `1:${plan.limits.defaultLeverage}`}
          />
          <LeaderRow
            label="Daily withdrawal"
            value={
              plan.limits.withdrawalDailyLimit
                ? formatMoney(plan.limits.withdrawalDailyLimit, plan.currency)
                : 'No cap'
            }
          />

          <AppText variant="micro" tone="tertiary" uppercase style={styles.detailTitle}>
            Included
          </AppText>
          {/* The fee discount first: on a tier ladder it is usually the only
              figure that decides whether an upgrade pays for itself. */}
          <LeaderRow
            label="Fee discount"
            value={perks.feeDiscountPercent > 0 ? pct(perks.feeDiscountPercent) : 'None'}
            tint={perks.feeDiscountPercent > 0 ? colors.up : undefined}
          />
          {/* No "Copy trading" or "Affiliate bonus" rows: both programmes are
              switched off on the server, so neither perk can be used. */}
          <Perk label="API access" on={perks.apiAccess} />
          <Perk label="Priority support" on={perks.prioritySupport} />
          <Perk label="Dedicated manager" on={perks.customSupport} />

          {rates ? (
            <>
              <AppText variant="micro" tone="tertiary" uppercase style={styles.detailTitle}>
                How it is billed
              </AppText>
              <LeaderRow label="Per device" value={`${formatMoney(rates.perDevicePerMonth, rates.currency)} /mo`} />
              <LeaderRow label="Per account" value={`${formatMoney(rates.perAccountPerMonth, rates.currency)} /mo`} />
              <LeaderRow label="Minimum" value={`${formatMoney(rates.minimumMonthlyFee, rates.currency)} /mo`} />
              {/* The formula, because three rates without it do not add up to
                  a number anybody can predict. */}
              <AppText variant="micro" tone="tertiary" style={styles.formula}>
                Charged monthly in arrears: the larger of the minimum, or per-device × devices plus
                per-account × accounts.
              </AppText>
            </>
          ) : null}
        </View>
      ) : null}

      <View style={styles.cardAction}>
        <Button
          label={current ? 'Current plan' : perks.postPaid ? 'Switch to usage billing' : 'Choose this plan'}
          onPress={onChoose}
          disabled={current || disabled}
          loading={busy}
          variant={current ? 'secondary' : 'primary'}
          fullWidth
        />
        <Pressable onPress={onToggle} hitSlop={8} accessibilityRole="button">
          <AppText variant="micro" tone="accent" weight="600" style={styles.more}>
            {expanded ? 'Show less' : 'See full details'}
          </AppText>
        </Pressable>
      </View>
    </View>
  );
};

/** A switch, said as on or off rather than shown only when true. */
const Perk = ({ label, on }: { label: string; on: boolean }): React.JSX.Element => {
  const { colors } = useTheme();
  // Absent perks are listed too: "what this tier does NOT include" is half of
  // what a comparison is for, and hiding them makes every plan look the same.
  return <LeaderRow label={label} value={on ? 'Yes' : 'No'} tint={on ? colors.up : colors.textTertiary} />;
};

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.lg,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerText: { flex: 1 },
  content: { paddingBottom: spacing.xxl },

  current: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: spacing.sm,
  },
  currentTop: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  currentRows: { gap: 3 },
  currentNote: { paddingTop: spacing.xs },
  currentAction: { paddingTop: spacing.xs },

  cycleRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  cycleTab: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: spacing.sm,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  cycleLabel: { fontSize: fontSize.small, letterSpacing: 0.4 },

  card: {
    marginHorizontal: spacing.md,
    marginTop: spacing.md,
    borderRadius: radius.lg,
    overflow: 'hidden',
  },
  cardHead: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    padding: spacing.md,
  },
  cardTitle: { flex: 1, gap: 3 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  chip: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 1,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  chipText: { fontSize: fontSize.micro, letterSpacing: 0.4 },
  priceBlock: { alignItems: 'flex-end', gap: 1 },
  priceUsage: { fontSize: fontSize.large },

  bullets: { paddingHorizontal: spacing.md, paddingBottom: spacing.sm, gap: 3 },
  bullet: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  tick: { fontSize: fontSize.small },
  bulletText: { flex: 1 },

  detail: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    paddingBottom: spacing.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 3,
  },
  detailTitle: { paddingTop: spacing.sm, paddingBottom: 2 },
  formula: { paddingTop: spacing.xs },

  cardAction: { padding: spacing.md, gap: spacing.sm, alignItems: 'center' },
  more: { textAlign: 'center' },

  footNote: { paddingHorizontal: spacing.md, paddingTop: spacing.lg },
  billingEmpty: { paddingHorizontal: spacing.md, paddingVertical: spacing.lg },
  billingRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  billingText: { flex: 1, gap: 2 },
  billingAmount: { alignItems: 'flex-end', gap: 2 },
});
