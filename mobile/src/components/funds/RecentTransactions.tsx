import React, { memo, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';

import { AppText } from '@/components/common/Text';
import { spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import { useWalletStore } from '@/store/walletStore';
import { fmtDT, moneyIn, recentMoves } from '@/utils/funds';

import { CardHeader, FCard, LinkText, StatusBadge, Tag } from './FundsUI';

/**
 * The strip the web keeps under every Wallet view except the Overview: the
 * last twelve deposits and withdrawals, and a way to the full history.
 */
export const RecentTransactions = memo(function RecentTransactions({ onViewAll }: { onViewAll?: () => void }) {
  const { colors } = useTheme();
  const deposits = useWalletStore(useShallow((s) => s.deposits));
  const withdrawals = useWalletStore(useShallow((s) => s.withdrawals));
  const recent = useMemo(() => recentMoves(deposits, withdrawals, 12), [deposits, withdrawals]);

  return (
    <FCard>
      <CardHeader title="Recent Transactions" action={onViewAll ? { label: 'View All', onPress: onViewAll } : undefined} />
      {recent.length === 0 ? (
        <AppText variant="caption" tone="tertiary" style={styles.center}>
          No transactions yet
        </AppText>
      ) : (
        recent.map(({ kind, row }) => {
          const dep = kind === 'deposit';
          return (
            <View key={`${kind}-${row.id}`} style={[styles.row, { borderTopColor: colors.border }]}>
              <View style={styles.flex}>
                <View style={styles.inline}>
                  <Tag label={dep ? 'Deposit' : 'Withdraw'} tone={dep ? 'up' : 'down'} />
                  <AppText variant="caption" tone="tertiary" numberOfLines={1}>
                    {row.method || '—'}
                  </AppText>
                </View>
                <AppText variant="micro" tone="tertiary" numeric>
                  {fmtDT(row.createdAt)} · {row.id.slice(-12)}
                </AppText>
              </View>
              <View style={styles.right}>
                <AppText variant="label" weight="700" tone={dep ? 'up' : 'down'} numeric>
                  {dep ? '+' : '-'}
                  {moneyIn(row.amount, row.currency || 'INR')}{' '}
                  <AppText variant="micro" tone="tertiary">
                    {row.currency || 'INR'}
                  </AppText>
                </AppText>
                <StatusBadge status={row.status} raw />
              </View>
            </View>
          );
        })
      )}
    </FCard>
  );
});

/** "Need help? Live chat" — the web's discreet support line under each view. */
export const HelpLine = ({ onChat }: { onChat: () => void }): React.JSX.Element => (
  <View style={styles.help}>
    <AppText variant="caption" tone="tertiary">
      Need help?
    </AppText>
    <LinkText label="Live chat" onPress={onChat} />
  </View>
);

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  center: { textAlign: 'center' },
  inline: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: spacing.md },
  right: { alignItems: 'flex-end', gap: 2 },
  help: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: spacing.md },
});
