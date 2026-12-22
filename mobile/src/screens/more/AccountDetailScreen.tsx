import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';

import { accountApi, buildBalance } from '@/api/account.api';
import { usdInrRate } from '@/api/fx.api';
import { IconButton } from '@/components/common/Button';
import { StaleTag } from '@/components/common/ConnectionPill';
import { Banner, LoadingView } from '@/components/common/Feedback';
import { LeaderRow } from '@/components/common/LeaderRow';
import { BackIcon } from '@/components/common/MenuIcons';
import { Header, Screen, SectionBand } from '@/components/common/Screen';
import { AppText } from '@/components/common/Text';
import { fontSize, radius, spacing } from '@/constants/theme';
import { useAccountBalance } from '@/hooks/useAccountBalance';
import { useTheme } from '@/hooks/useTheme';
import type { MoreStackParamList } from '@/navigation/types';
import { marginHealth, planFor, selectPlans, useAccountStore } from '@/store/accountStore';
import { usePositionsStore } from '@/store/positionsStore';
import type { AccountBalance, AccountPlan, TradingAccount } from '@/types/trading';
import { totalsByCurrency } from '@/utils/accountTotals';
import { toNumber } from '@/utils/decimal';
import {
  EMPTY,
  formatAge,
  formatLeverage,
  formatMarginLevel,
  formatMoney,
  formatSignedMoney,
} from '@/utils/format';

type Props = NativeStackScreenProps<MoreStackParamList, 'AccountDetail'>;

const HEALTH_COPY: Record<ReturnType<typeof marginHealth>, string> = {
  safe: 'Comfortable',
  caution: 'Adequate',
  warning: 'Close to margin call',
  critical: 'At risk of stop-out',
  none: 'No margin in use',
};

/**
 * Every account this login holds, and the full breakdown of each.
 *
 * It used to show ONE — whichever was selected — which meant a trader with
 * three accounts had to switch, come back, switch again to compare them, and
 * the screen called "Account" could not answer "how much do I have in total?"
 * at all.
 *
 * Two different sources, and the difference is the honest part:
 *
 *   • The SELECTED account uses the live balance, which folds in floating P&L
 *     from its open positions — that is the only account whose positions this
 *     app has loaded.
 *   • Every other account shows SETTLED CASH, built from its own wallet rows.
 *     That figure is complete when nothing is open, and where it is not, the
 *     card says so rather than printing an equity it cannot know.
 *
 * Inventing the missing half would be easy and wrong: it would put a number
 * next to "Equity" that no server ever computed.
 */
export const AccountDetailScreen = ({ navigation }: Props): React.JSX.Element => {
  const { colors } = useTheme();

  const accounts = useAccountStore((s) => s.accounts);
  const selectedId = useAccountStore((s) => s.selectedId);
  const selectAccount = useAccountStore((s) => s.select);
  const plans = useAccountStore(useShallow(selectPlans));
  const live = useAccountBalance();
  const status = useAccountStore((s) => s.status);
  const refreshBalance = useAccountStore((s) => s.refreshBalance);

  const positions = usePositionsStore((s) => s.positions);
  const positionsAccountId = usePositionsStore((s) => s.accountId);

  /** Settled cash per account, keyed by account id. */
  const [settled, setSettled] = useState<Record<string, AccountBalance>>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  /**
   * Which card is open. `undefined` means the trader has not chosen yet, and
   * the active account stands in — as a plain state default it would capture
   * whatever `selectedId` was at mount, which on a cold start is null, leaving
   * every card shut. Once they tap, their choice wins and stops being derived.
   */
  const [openId, setOpenId] = useState<string | null | undefined>(undefined);
  const openedId = openId === undefined ? selectedId : openId;
  const [stale, setStale] = useState(false);

  /**
   * One wallets call for every account, not one per card.
   *
   * `/wallet/balances` already returns every row this login owns, so the
   * per-account figures are a grouping of one response — asking once per
   * account would be N requests for data we already hold.
   */
  const loadAll = useCallback(async (): Promise<void> => {
    try {
      const [wallets, fxRate] = await Promise.all([accountApi.wallets(), usdInrRate()]);
      const now = Date.now();
      const next: Record<string, AccountBalance> = {};
      for (const a of accounts) {
        // '0' floating: these are settled cash. See the note above.
        next[a.id] = buildBalance(a.id, wallets, '0', now, a.baseCurrency, fxRate);
      }
      setSettled(next);
      setLoadError(null);
    } catch {
      // The store's own balance still covers the selected account, so the
      // screen degrades to what it used to be rather than going blank.
      setLoadError('Could not load the other accounts. Pull down to retry.');
    } finally {
      setLoading(false);
    }
  }, [accounts]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    setStale(status === 'stale');
  }, [status]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    await Promise.all([refreshBalance(), loadAll()]);
    setRefreshing(false);
  }, [refreshBalance, loadAll]);

  /** The figure to show for an account, and whether it is the live one. */
  const balanceFor = useCallback(
    (a: TradingAccount): { balance: AccountBalance | null; isLive: boolean } => {
      if (a.id === selectedId && live) return { balance: live, isLive: true };
      return { balance: settled[a.id] ?? null, isLive: false };
    },
    [live, selectedId, settled],
  );

  /** Totals across every account, grouped by currency — see accountTotals. */
  const totals = useMemo(
    () =>
      totalsByCurrency(
        accounts.map((a) => balanceFor(a).balance).filter((b): b is AccountBalance => b !== null),
      ),
    [accounts, balanceFor],
  );

  if (loading && accounts.length === 0) {
    return (
      <Screen>
        <Header
          title="Account details"
          left={
            <IconButton onPress={navigation.goBack} accessibilityLabel="Back">
              <BackIcon />
            </IconButton>
          }
        />
        <LoadingView label="Loading accounts" />
      </Screen>
    );
  }

  return (
    <Screen>
      <Header
        title="Account details"
        subtitle={accounts.length === 1 ? accounts[0]?.accountNumber : `${accounts.length} accounts`}
        left={
          <IconButton onPress={navigation.goBack} accessibilityLabel="Back">
            <BackIcon />
          </IconButton>
        }
      />

      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void handleRefresh()}
            tintColor={colors.accent}
            colors={[colors.accent]}
          />
        }
      >
        {loadError ? <Banner message={loadError} tone="danger" /> : null}

        {/* Across everything — per currency, because a cross-currency total
            needs a rate and would agree with no statement. */}
        {/* One account has nothing to total — the card below already says it. */}
        {accounts.length > 1 && totals.length > 0 ? (
          <>
            <SectionBand title="Total" note={`${accounts.length} accounts`} />
            <View style={[styles.totals, { backgroundColor: colors.surface, borderBottomColor: colors.border }]}>
              {totals.map((t) => (
                <View key={t.currency} style={styles.totalRow}>
                  <LeaderRow
                    label={`Balance · ${t.currency}`}
                    value={formatMoney(t.balance, t.currency)}
                    emphasis
                  />
                  <LeaderRow
                    label={`Available · ${t.currency}`}
                    value={formatMoney(t.free, t.currency)}
                    tint={colors.accent}
                  />
                </View>
              ))}
            </View>
          </>
        ) : null}

        <SectionBand title="Accounts" />

        {accounts.map((a) => {
          const { balance, isLive } = balanceFor(a);
          const open = openedId === a.id;
          const current = a.id === selectedId;
          // Only the selected account has its positions loaded, so only it can
          // have a position count.
          const openPositions = current && positionsAccountId === a.id ? positions.length : null;

          return (
            <AccountCard
              key={a.id}
              account={a}
              plan={planFor(plans, a)}
              balance={balance}
              isLive={isLive}
              stale={isLive && stale}
              current={current}
              expanded={open}
              openPositions={openPositions}
              onToggle={() => setOpenId(open ? null : a.id)}
              onSelect={() => selectAccount(a.id)}
            />
          );
        })}

        <AppText variant="micro" tone="tertiary" style={styles.note}>
          All figures are reported by your broker. Margin requirements and stop-out levels are
          enforced by the broker, not by this app.
        </AppText>
      </ScrollView>
    </Screen>
  );
};

/**
 * One account.
 *
 * Collapsed: what it is and what is in it. Opened: the full funds, margin and
 * terms breakdown that this screen used to show for one account only.
 */
const AccountCard = ({
  account,
  plan,
  balance,
  isLive,
  stale,
  current,
  expanded,
  openPositions,
  onToggle,
  onSelect,
}: {
  account: TradingAccount;
  /** The admin tier behind account.accountType, or null if unread. */
  plan: AccountPlan | null;
  balance: AccountBalance | null;
  isLive: boolean;
  stale: boolean;
  current: boolean;
  expanded: boolean;
  openPositions: number | null;
  onToggle: () => void;
  onSelect: () => void;
}): React.JSX.Element => {
  const { colors } = useTheme();

  const currency = balance?.currency ?? account.baseCurrency ?? 'USD';
  const health = marginHealth(balance?.marginLevel ?? null);
  const healthColor =
    health === 'critical' ? colors.down : health === 'warning' ? colors.warning : colors.up;

  const floating = balance ? toNumber(balance.floatingPnl) : 0;

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: colors.surface,
          borderColor: current ? colors.accent : colors.border,
          borderWidth: current ? 1 : StyleSheet.hairlineWidth,
        },
      ]}
    >
      <Pressable
        onPress={onToggle}
        android_ripple={{ color: colors.surfaceSunken }}
        style={styles.cardHead}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={`${account.accountNumber}. ${expanded ? 'Hide' : 'Show'} details.`}
      >
        <View style={styles.cardTitle}>
          <View style={styles.nameRow}>
            <AppText variant="heading" weight="700" numberOfLines={1}>
              {account.nickname ?? plan?.name ?? account.accountNumber}
            </AppText>
            {current ? (
              <View style={[styles.chip, { borderColor: colors.accent, backgroundColor: colors.accentSoft }]}>
                <AppText style={styles.chipText} tone="accent" weight="700" uppercase>
                  Active
                </AppText>
              </View>
            ) : null}
            {/* The admin's badge, if they set one — "Popular", "Best value",
                whatever they typed. Purely their words. */}
            {plan?.badge ? (
              <View style={[styles.chip, { borderColor: colors.border }]}>
                <AppText style={styles.chipText} tone="tertiary" weight="700" uppercase>
                  {plan.badge}
                </AppText>
              </View>
            ) : null}
            {stale ? <StaleTag /> : null}
          </View>
          <AppText variant="caption" tone="tertiary" numberOfLines={1}>
            {account.accountNumber} · {plan?.name ?? account.accountType} ·{' '}
            {formatLeverage(account.leverage)}
          </AppText>
        </View>

        <View style={styles.money}>
          <AppText variant="title" numeric weight="700">
            {balance ? formatMoney(isLive ? balance.equity : balance.balance, currency) : EMPTY}
          </AppText>
          {/* Named for what it IS. An account whose positions this app has not
              loaded has settled cash, not equity, and calling it equity would
              be a figure no server computed. */}
          <AppText variant="micro" tone="tertiary" uppercase>
            {isLive ? 'Equity' : 'Balance'}
          </AppText>
        </View>
      </Pressable>

      {expanded ? (
        <View style={[styles.detail, { borderTopColor: colors.border }]}>
          <AppText variant="micro" tone="tertiary" uppercase style={styles.detailTitle}>
            Funds
          </AppText>
          <LeaderRow
            label="Balance (ledger)"
            value={balance ? formatMoney(balance.balance, currency) : EMPTY}
          />
          {isLive ? (
            <>
              <LeaderRow
                label="Floating P&amp;L"
                value={balance ? formatSignedMoney(balance.floatingPnl, currency) : EMPTY}
                tint={floating > 0 ? colors.up : floating < 0 ? colors.down : undefined}
              />
              <LeaderRow
                label="Equity"
                value={balance ? formatMoney(balance.equity, currency) : EMPTY}
              />
            </>
          ) : (
            <AppText variant="micro" tone="tertiary" style={styles.settledNote}>
              Floating P&amp;L and equity need this account&apos;s open positions, which load when
              it is the active one. Switch to it below to see them.
            </AppText>
          )}

          <AppText variant="micro" tone="tertiary" uppercase style={styles.detailTitle}>
            Margin
          </AppText>
          <LeaderRow
            label="Blocked margin"
            value={balance ? formatMoney(balance.usedMargin, currency) : EMPTY}
          />
          <LeaderRow
            label="Available margin"
            value={balance ? formatMoney(balance.freeMargin, currency) : EMPTY}
          />
          {isLive ? (
            <LeaderRow
              label="Margin level"
              value={formatMarginLevel(balance?.marginLevel ?? null)}
              tint={health === 'critical' ? colors.down : health === 'warning' ? colors.warning : undefined}
            />
          ) : null}

          {isLive && balance?.marginLevel !== null && balance?.marginLevel !== undefined ? (
            <View style={styles.healthBar}>
              <View style={[styles.healthDot, { backgroundColor: healthColor }]} />
              <AppText variant="caption" tone="secondary">
                {HEALTH_COPY[health]}
              </AppText>
            </View>
          ) : null}

          <AppText variant="micro" tone="tertiary" uppercase style={styles.detailTitle}>
            Terms
          </AppText>
          {/* The tier's own name where the raw code used to be. `accountType`
              is a plan CODE; the admin names it, badges it and writes its fee
              and support wording, and none of that reached this app. */}
          <LeaderRow label="Account type" value={plan?.name ?? account.accountType ?? EMPTY} />
          <LeaderRow label="Leverage" value={formatLeverage(account.leverage)} />
          <LeaderRow label="Base currency" value={account.baseCurrency ?? EMPTY} />
          {openPositions !== null ? (
            <LeaderRow label="Open positions" value={String(openPositions)} />
          ) : null}
          <LeaderRow
            label="Trading"
            value={account.isTradingEnabled ? 'Enabled' : 'Disabled'}
            tint={account.isTradingEnabled ? undefined : colors.warning}
          />

          {/* The admin's own wording, shown only where they wrote something.
              A tier with no support line gets no support row — inventing a
              default would put words in their mouth. */}
          {plan ? (
            <>
              {plan.feeDisplay ? <LeaderRow label="Fees" value={plan.feeDisplay} /> : null}
              {plan.instrumentsLabel ? (
                <LeaderRow label="Instruments" value={plan.instrumentsLabel} />
              ) : null}
              {plan.supportLabel ? <LeaderRow label="Support" value={plan.supportLabel} /> : null}
              {plan.accessLabel ? <LeaderRow label="Access" value={plan.accessLabel} /> : null}
              {plan.minDeposit !== null ? (
                <LeaderRow label="Minimum deposit" value={formatMoney(plan.minDeposit, currency)} />
              ) : null}
              {/* null is UNLIMITED here, which the tier says explicitly — not
                  a missing value, and certainly not zero. */}
              <LeaderRow
                label="Maximum leverage"
                value={plan.maxLeverage === null ? 'Unlimited' : formatLeverage(plan.maxLeverage)}
              />
              {plan.description ? (
                <AppText variant="micro" tone="tertiary" style={styles.settledNote}>
                  {plan.description}
                </AppText>
              ) : null}
            </>
          ) : null}

          {balance && isLive ? (
            <AppText variant="micro" tone={stale ? 'warning' : 'tertiary'} numeric style={styles.asOf}>
              {stale ? `Last confirmed ${formatAge(balance.asOf)}` : `Updated ${formatAge(balance.asOf)}`}
            </AppText>
          ) : null}
        </View>
      ) : null}

      {!current ? (
        <Pressable
          onPress={onSelect}
          android_ripple={{ color: colors.surfaceSunken }}
          style={[styles.switch, { borderTopColor: colors.border }]}
          accessibilityRole="button"
          accessibilityLabel={`Trade on ${account.accountNumber}`}
        >
          <AppText variant="label" tone="accent" weight="700">
            Switch to this account
          </AppText>
        </Pressable>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  content: { paddingBottom: spacing.xxl },

  totals: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: spacing.sm,
  },
  totalRow: { gap: 3 },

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
  money: { alignItems: 'flex-end', gap: 1 },

  detail: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    paddingBottom: spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 3,
  },
  detailTitle: { paddingTop: spacing.sm, paddingBottom: 2 },
  settledNote: { paddingVertical: spacing.xs },
  healthBar: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingTop: spacing.xs },
  healthDot: { width: 6, height: 6, borderRadius: radius.pill },
  asOf: { paddingTop: spacing.sm },

  switch: {
    alignItems: 'center',
    paddingVertical: spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
  },

  note: { textAlign: 'center', paddingHorizontal: spacing.xl, paddingTop: spacing.xl },
});
