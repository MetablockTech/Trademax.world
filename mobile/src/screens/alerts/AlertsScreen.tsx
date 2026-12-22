import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';

import { AlertSheet } from '@/components/alerts/AlertSheet';
import { Button } from '@/components/common/Button';
import { DrawerButton } from '@/components/common/DrawerButton';
import { Banner, EmptyState, ErrorView, LoadingView } from '@/components/common/Feedback';
import { Header, Screen } from '@/components/common/Screen';
import { Sheet } from '@/components/common/Sheet';
import { AppText } from '@/components/common/Text';
import { spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import type { MoreStackParamList } from '@/navigation/types';
import { selectSortedAlerts, useAlertsStore } from '@/store/alertsStore';
import type { AlertStatus, PriceAlert } from '@/types/alerts';
import { INTERVAL_LABELS, TRIGGERS } from '@/utils/alertSpec';
import { formatDateTime } from '@/utils/format';
import { wsManager } from '@/websocket/WebSocketManager';

type Props = NativeStackScreenProps<MoreStackParamList, 'Alerts'>;

const STATUS_LABEL: Record<AlertStatus, string> = {
  ACTIVE: 'On',
  TRIGGERED: 'Fired',
  EXPIRED: 'Expired',
  PAUSED: 'Off',
};

/**
 * Signals & Alerts — every alert, on any symbol.
 *
 * An alert is a set of conditions (price, volume or an indicator) checked on
 * the server, so it fires with the app closed: as a push, a bell entry and,
 * if asked, an email. Tap one to edit it; the switch pauses it; × deletes.
 * New alerts are usually made from the chart, at a price; "+" here makes one
 * on any symbol.
 */
export const AlertsScreen = (_props: Props): React.JSX.Element => {
  const { colors } = useTheme();

  const alerts = useAlertsStore(useShallow(selectSortedAlerts));
  const loading = useAlertsStore((s) => s.loading);
  const refreshing = useAlertsStore((s) => s.refreshing);
  const error = useAlertsStore((s) => s.error);
  const pendingIds = useAlertsStore((s) => s.pendingIds);
  const load = useAlertsStore((s) => s.load);
  const removeAlert = useAlertsStore((s) => s.removeAlert);
  const toggleAlert = useAlertsStore((s) => s.toggleAlert);
  const clearError = useAlertsStore((s) => s.clearError);

  /** null = closed; {} = new; { alert } = edit. */
  const [sheet, setSheet] = useState<{ alert?: PriceAlert } | null>(null);
  /** The alert whose delete is being confirmed — the web asks first too. */
  const [deleting, setDeleting] = useState<PriceAlert | null>(null);

  useEffect(() => {
    void load();
    return clearError;
  }, [clearError, load]);

  // Fired, expired or edited elsewhere → re-read, so a status is never stale.
  useEffect(() => wsManager.subscribe('user:alerts', () => { void load({ refresh: true }); }), [load]);

  const onRefresh = useCallback(() => {
    void load({ refresh: true });
  }, [load]);

  const renderAlert = useCallback(
    ({ item }: { item: PriceAlert }) => {
      const busy = pendingIds.has(item.id);
      const fired = item.triggeredAt !== null;
      const tone = item.status === 'ACTIVE' ? 'up' : item.status === 'TRIGGERED' ? 'accent' : 'tertiary';

      return (
        <Pressable
          onPress={() => setSheet({ alert: item })}
          android_ripple={{ color: colors.surfaceSunken }}
          style={[styles.row, { borderBottomColor: colors.border }]}
          accessibilityRole="button"
          accessibilityLabel={`Edit alert ${item.symbol} ${item.summary}`}
        >
          <View style={styles.rowText}>
            <AppText variant="label" weight="700">{item.symbol}</AppText>
            <AppText variant="caption" numberOfLines={2}>{item.summary}</AppText>
            <AppText variant="micro" tone="tertiary" numeric numberOfLines={1}>
              {INTERVAL_LABELS[item.interval]} · {TRIGGERS[item.trigger].label}
              {item.expiresAt ? ` · until ${formatDateTime(item.expiresAt)}` : ' · open-ended'}
            </AppText>
            {/* "When it fired" is the fact a trader checks first on a fired alert. */}
            {fired ? (
              <AppText variant="micro" tone="tertiary" numeric>
                Fired {formatDateTime(item.triggeredAt)}
                {item.triggeredPrice ? ` @ ${item.triggeredPrice}` : ''}
                {item.triggerCount > 1 ? ` · ${item.triggerCount}×` : ''}
              </AppText>
            ) : null}
          </View>

          <View style={styles.rowActions}>
            <Pressable
              onPress={() => void toggleAlert(item.id)}
              disabled={busy}
              android_ripple={{ color: colors.surfaceSunken, borderless: true }}
              style={[
                styles.pill,
                { borderColor: item.isActive ? colors.up : colors.border, opacity: busy ? 0.5 : 1 },
              ]}
              accessibilityRole="button"
              accessibilityLabel={item.isActive ? 'Turn alert off' : 'Turn alert on'}
            >
              <AppText variant="micro" weight="700" tone={tone} uppercase>
                {STATUS_LABEL[item.status]}
              </AppText>
            </Pressable>

            <Pressable
              onPress={() => setDeleting(item)}
              disabled={busy}
              android_ripple={{ color: colors.surfaceSunken, borderless: true }}
              style={{ opacity: busy ? 0.5 : 1 }}
              accessibilityRole="button"
              accessibilityLabel="Delete alert"
            >
              <AppText variant="label" tone="down">×</AppText>
            </Pressable>
          </View>
        </Pressable>
      );
    },
    [colors, pendingIds, toggleAlert],
  );

  const isEmpty = alerts.length === 0;

  return (
    <Screen sunken edges={['top']}>
      <Header
        title="Signals & Alerts"
        subtitle="Price, volume and indicator alerts"
        left={<DrawerButton />}
        right={
          <Pressable
            onPress={() => setSheet({})}
            android_ripple={{ color: colors.surfaceSunken, borderless: true }}
            accessibilityRole="button"
            accessibilityLabel="New alert"
          >
            <AppText variant="title" tone="accent" weight="600">+</AppText>
          </Pressable>
        }
      />

      {error ? <Banner message={error.message} tone="danger" /> : null}

      {loading && isEmpty ? (
        <LoadingView label="Loading alerts" />
      ) : error && isEmpty ? (
        <ErrorView error={error} onRetry={onRefresh} />
      ) : (
        <FlatList
          data={alerts}
          keyExtractor={(a) => a.id}
          renderItem={renderAlert}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} />
          }
          ListEmptyComponent={
            <EmptyState
              title="No alerts yet"
              message="Set one and you are told when it happens — a price, a volume spike or an indicator — without watching the chart. On a chart, press the alarm, or hold on the chart and tap Alert."
              actionLabel="New alert"
              onAction={() => setSheet({})}
            />
          }
          contentContainerStyle={isEmpty ? styles.emptyList : undefined}
        />
      )}

      <AlertSheet
        visible={sheet !== null}
        onClose={() => setSheet(null)}
        alert={sheet?.alert ?? null}
        pickSymbol
      />

      <Sheet
        visible={deleting !== null}
        onClose={() => setDeleting(null)}
        title="Delete this alert?"
        subtitle={deleting ? `${deleting.symbol} · ${deleting.summary}` : undefined}
        footer={
          <View style={styles.sheetFooter}>
            <View style={styles.flex}>
              <Button label="Keep it" variant="secondary" fullWidth onPress={() => setDeleting(null)} />
            </View>
            <View style={styles.flex}>
              <Button
                label="Delete"
                variant="danger"
                fullWidth
                onPress={() => {
                  const target = deleting;
                  setDeleting(null);
                  if (target) void removeAlert(target.id);
                }}
              />
            </View>
          </View>
        }
      >
        <AppText variant="body" tone="secondary">
          It stops watching for this. Turning it off instead keeps it for later.
        </AppText>
      </Sheet>
    </Screen>
  );
};

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowText: { flex: 1, gap: 2 },
  rowActions: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  pill: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  emptyList: { flexGrow: 1 },
  sheetFooter: { flexDirection: 'row', gap: spacing.md },
  flex: { flex: 1 },
});
