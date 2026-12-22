import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';

import { Segmented } from '@/components/common/Controls';
import { DrawerButton } from '@/components/common/DrawerButton';
import { Banner, EmptyState, ErrorView, LoadingView } from '@/components/common/Feedback';
import { Header, Screen } from '@/components/common/Screen';
import { AppText } from '@/components/common/Text';
import { ORDER_SIDE } from '@/constants/trading';
import { spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import type { MoreStackParamList } from '@/navigation/types';
import { selectAccountId, useAccountStore } from '@/store/accountStore';
import { useHistoryStore } from '@/store/historyStore';
import { selectWorkingOrders, useOrdersStore } from '@/store/ordersStore';
import { useInstrumentsStore } from '@/store/instrumentsStore';
import type { Order } from '@/types/trading';
import { formatDateTime, formatPrice } from '@/utils/format';

type Props = NativeStackScreenProps<MoreStackParamList, 'Orders'>;

type Tab = 'working' | 'done';

const TABS: readonly { value: Tab; label: string }[] = [
  { value: 'working', label: 'Working' },
  { value: 'done', label: 'Completed' },
];

/**
 * Orders.
 *
 * Two lists that answer different questions. WORKING is live state a trader
 * can still act on, so it carries a Cancel. COMPLETED is the record of what
 * happened, which is why a rejected order belongs there and nowhere else — it
 * never became a position, so the History tab's Positions view cannot show it.
 *
 * The working list comes from ordersStore, which the Trade screen already
 * keeps reconciled; the completed list comes from historyStore, which already
 * fetches order history for its own Orders tab. Neither is fetched twice.
 */
export const OrdersScreen = (_props: Props): React.JSX.Element => {
  const { colors } = useTheme();
  const accountId = useAccountStore(selectAccountId);

  // useShallow: selectWorkingOrders filters, so it builds a new array on every
  // call and zustand v5 compares snapshots by identity. Bare, it loops.
  const working = useOrdersStore(useShallow(selectWorkingOrders));
  const ordersStatus = useOrdersStore((s) => s.status);
  const ordersError = useOrdersStore((s) => s.error);
  const fetchOrders = useOrdersStore((s) => s.fetch);
  const cancelOrder = useOrdersStore((s) => s.cancel);
  const pendingIds = useOrdersStore((s) => s.pendingIds);

  const completed = useHistoryStore(useShallow((s) => s.orders));
  const historyLoading = useHistoryStore((s) => s.loading);
  const loadHistory = useHistoryStore((s) => s.fetch);

  const bySymbol = useInstrumentsStore((s) => s.bySymbol);
  const [tab, setTab] = useState<Tab>('working');

  useEffect(() => {
    if (!accountId) return;
    void fetchOrders(accountId);
    void loadHistory(accountId);
  }, [accountId, fetchOrders, loadHistory]);

  const onRefresh = useCallback(() => {
    if (!accountId) return;
    void fetchOrders(accountId);
    void loadHistory(accountId, { refresh: true });
  }, [accountId, fetchOrders, loadHistory]);

  const rows = tab === 'working' ? working : completed;
  const refreshing = tab === 'working' ? ordersStatus === 'reconciling' : false;
  const loading = tab === 'working' ? ordersStatus === 'loading' : historyLoading;

  const counts = useMemo(
    () => ({ working: working.length, done: completed.length }),
    [completed.length, working.length],
  );

  const renderOrder = useCallback(
    ({ item }: { item: Order }) => {
      const precision = bySymbol[item.symbol]?.pricePrecision ?? 2;
      const isBuy = item.side === ORDER_SIDE.BUY;
      const status = String(item.status).toUpperCase();
      const busy = pendingIds?.has?.(item.id) ?? false;
      const cancellable = tab === 'working';

      const statusTone = status === 'FILLED'
        ? 'up'
        : status === 'REJECTED' || status === 'CANCELLED' || status === 'CANCELED'
          ? 'down'
          : 'tertiary';

      return (
        <View style={[styles.row, { borderBottomColor: colors.border }]}>
          <View style={styles.rowText}>
            <View style={styles.rowTitle}>
              <AppText variant="label" weight="700">
                {item.symbol}
              </AppText>
              <AppText variant="caption" tone={isBuy ? 'up' : 'down'} weight="600">
                {isBuy ? 'buy' : 'sell'} {item.quantity}
              </AppText>
              <AppText variant="micro" tone="tertiary" uppercase>
                {item.type}
              </AppText>
            </View>

            <AppText variant="micro" tone="tertiary" numeric>
              {item.price ? formatPrice(item.price, precision) : 'at market'}
              {item.filledQuantity && item.filledQuantity !== '0'
                ? ` · filled ${item.filledQuantity}/${item.quantity}`
                : ''}
            </AppText>
            <AppText variant="micro" tone="tertiary" numeric>
              {formatDateTime(item.createdAt)}
            </AppText>

            {/* The reason is the entire value of this screen for a rejected
                order — without it the row says REJECTED and nothing else. */}
            {item.rejectReason ? (
              <AppText variant="micro" tone="down" numberOfLines={2}>
                {item.rejectReason}
              </AppText>
            ) : null}
          </View>

          {cancellable ? (
            <Pressable
              onPress={() => void cancelOrder(item.id)}
              disabled={busy}
              android_ripple={{ color: colors.surfaceSunken, borderless: true }}
              style={[styles.cancel, { borderColor: colors.border, opacity: busy ? 0.4 : 1 }]}
              accessibilityRole="button"
              accessibilityLabel={`Cancel ${item.symbol} order`}
            >
              <AppText variant="micro" tone="down" weight="700" uppercase>
                Cancel
              </AppText>
            </Pressable>
          ) : (
            <AppText variant="caption" tone={statusTone} weight="700" uppercase>
              {status}
            </AppText>
          )}
        </View>
      );
    },
    [bySymbol, cancelOrder, colors, pendingIds, tab],
  );

  if (!accountId) {
    return (
      <Screen sunken edges={['top']}>
        <Header title="Orders" left={<DrawerButton />} />
        <EmptyState
          title="No account selected"
          message="Orders belong to a trading account — pick one first."
        />
      </Screen>
    );
  }

  const isEmpty = rows.length === 0;

  return (
    <Screen sunken edges={['top']}>
      <Header title="Orders" left={<DrawerButton />} />

      {ordersError ? <Banner message={ordersError.message} tone="danger" /> : null}

      <View style={styles.tabs}>
        <Segmented
          options={TABS.map((t) => ({
            value: t.value,
            // The count rides on the tab: "are any of mine still working?" is
            // the question this screen is opened to answer.
            label: `${t.label} (${t.value === 'working' ? counts.working : counts.done})`,
          }))}
          value={tab}
          onChange={setTab}
        />
      </View>

      {loading && isEmpty ? (
        <LoadingView label="Loading orders" />
      ) : ordersError && isEmpty ? (
        <ErrorView error={ordersError} onRetry={onRefresh} />
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(o) => o.id}
          renderItem={renderOrder}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} />
          }
          ListEmptyComponent={
            <EmptyState
              title={tab === 'working' ? 'Nothing working' : 'No completed orders'}
              message={
                tab === 'working'
                  ? 'Limit and stop orders waiting to trigger appear here.'
                  : 'Filled, cancelled and rejected orders appear here once there are some.'
              }
            />
          }
          contentContainerStyle={isEmpty ? styles.emptyList : undefined}
        />
      )}
    </Screen>
  );
};

const styles = StyleSheet.create({
  tabs: { padding: spacing.md, paddingBottom: spacing.sm },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowText: { flex: 1, gap: 2 },
  rowTitle: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.xs },
  cancel: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  emptyList: { flexGrow: 1 },
});
