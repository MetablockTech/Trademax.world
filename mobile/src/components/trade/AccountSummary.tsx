import React, { memo } from 'react';
import { StyleSheet, View } from 'react-native';

import { StaleTag } from '@/components/common/ConnectionPill';
import { LeaderRow } from '@/components/common/LeaderRow';
import { AppText } from '@/components/common/Text';
import { spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import { marginHealth, type MarginHealth } from '@/store/accountStore';
import type { SyncStatus } from '@/store/positionsStore';
import type { AccountBalance } from '@/types/trading';
import { toNumber } from '@/utils/decimal';
import { EMPTY, formatAge, formatMarginLevel, formatMoney, formatSignedMoney } from '@/utils/format';

interface Props {
  balance: AccountBalance | null;
  status: SyncStatus;
}

/**
 * Only the two states that mean "act now" get a colour. A healthy margin
 * level is ordinary text — painting it green would make the warning colours
 * one shade in a gradient instead of an alarm.
 */
const HEALTH_TONE: Record<MarginHealth, 'default' | 'warning' | 'down'> = {
  safe: 'default',
  caution: 'default',
  warning: 'warning',
  critical: 'down',
  none: 'default',
};

/**
 * Account figures, laid out the way a terminal prints them.
 *
 * Every value comes from the server. This component performs NO arithmetic on
 * them — it formats and lays them out. That is what makes the block
 * trustworthy: whatever the broker's ledger says is what the trader reads,
 * including any gap between equity and balance + floating that a local
 * recalculation would have quietly papered over.
 *
 * Always open, and deliberately NOT collapsible. Free margin and margin level
 * are what say whether the next order can be placed at all; hiding them
 * behind a tap puts the two numbers that stop an account being liquidated one
 * interaction further away than the position rows underneath. The band over
 * each position group collapses instead — that is the list, and a list is a
 * thing you fold.
 *
 * When the figures are stale they still show, with a STALE tag and their age.
 * Never blanked, never zeroed.
 */
export const AccountSummary = memo(function AccountSummary({ balance, status }: Props) {
  const { colors } = useTheme();

  const stale = status === 'stale';
  const currency = balance?.currency ?? 'USD';

  const floating = balance ? toNumber(balance.floatingPnl) : 0;
  const floatingColour =
    floating > 0 ? colors.positive : floating < 0 ? colors.down : colors.textSecondary;
  const health = marginHealth(balance?.marginLevel ?? null);
  const healthTone = HEALTH_TONE[health];
  const levelTint =
    healthTone === 'down' ? colors.down : healthTone === 'warning' ? colors.warning : undefined;

  return (
    <View
      style={[styles.container, { backgroundColor: colors.surface, borderBottomColor: colors.border }]}
    >
      <View style={styles.head}>
        <View style={styles.headLeft}>
          <AppText variant="title" numeric weight="600">
            {balance ? formatMoney(balance.balance, currency) : EMPTY}
          </AppText>
          {stale ? <StaleTag /> : null}
        </View>

        <AppText style={[styles.floating, { color: floatingColour }]} numeric weight="600">
          {balance ? formatSignedMoney(balance.floatingPnl, currency) : EMPTY}
        </AppText>
      </View>

      {stale && balance ? (
        <AppText variant="micro" tone="warning" numeric style={styles.age}>
          As of {formatAge(balance.asOf)}
        </AppText>
      ) : null}

      <View style={[styles.rows, { borderTopColor: colors.border }]}>
        <LeaderRow
          label="Balance"
          value={balance ? formatMoney(balance.balance, currency) : EMPTY}
        />
        <LeaderRow label="Equity" value={balance ? formatMoney(balance.equity, currency) : EMPTY} />
        <LeaderRow
          label="Margin"
          value={balance ? formatMoney(balance.usedMargin, currency) : EMPTY}
        />
        <LeaderRow
          label="Free margin"
          value={balance ? formatMoney(balance.freeMargin, currency) : EMPTY}
        />
        <LeaderRow
          label="Margin level"
          value={formatMarginLevel(balance?.marginLevel ?? null)}
          tint={levelTint}
        />
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  container: { borderBottomWidth: StyleSheet.hairlineWidth },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.lg,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
  },
  headLeft: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flex: 1 },
  floating: { fontSize: 16 },
  age: { paddingHorizontal: spacing.md, paddingBottom: spacing.xs },
  rows: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 3,
  },
});
