import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, Share, StyleSheet, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';

import { reportsApi } from '@/api/reports.api';
import { Button, Chip } from '@/components/common/Button';
import { TextField } from '@/components/common/Controls';
import { DrawerButton } from '@/components/common/DrawerButton';
import { Banner } from '@/components/common/Feedback';
import { KeyboardAvoider } from '@/components/common/KeyboardAvoider';
import { Header, Screen, SectionTitle } from '@/components/common/Screen';
import { AppText } from '@/components/common/Text';
import { ORDER_SIDE } from '@/constants/trading';
import { radius, spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import type { MoreStackParamList } from '@/navigation/types';
import { useAccountStore } from '@/store/accountStore';
import { useInstrumentsStore } from '@/store/instrumentsStore';
import { useToastStore } from '@/store/toastStore';
import type { NormalisedError } from '@/types/api';
import type { Order } from '@/types/trading';
import { isNormalisedError, normaliseError } from '@/utils/errors';
import { formatDateTime, formatPrice, formatSignedMoney } from '@/utils/format';
import {
  EMPTY_STATS,
  EXPORTS,
  MAX_SHARE_CHARS,
  exportParams,
  orderStatusTone,
  parseDay,
  plainSigned,
  rangeError,
  reportCurrency,
  winRate,
  type ExportKind,
  type ReportStats,
} from '@/utils/reports';

type Props = NativeStackScreenProps<MoreStackParamList, 'Reports'>;

/**
 * Reports: realized P&L, win rate, winners and
 * losers over every closed trade; links to the order history, the wallet
 * ledger and price alerts; the three CSV exports; and the recent order
 * activity.
 *
 * ── ON PURPOSE ────────────────────────────────────────────────────────
 * - One account choice drives the figures, the activity AND the exports.
 *   Summing every account into one P&L stamped "$" would mix demo and real,
 *   dollars and rupees. A total carries a currency only when every account
 *   in scope shares one; otherwise it is shown bare, and the screen says to
 *   pick an account.
 * - A phone has no Downloads link: an export opens the share sheet with the
 *   CSV (save it to Files / Drive, mail it). Dates are typed dd/mm/yyyy.
 * ──────────────────────────────────────────────────────────────────────
 */
export const ReportsScreen = ({ navigation }: Props): React.JSX.Element => {
  const { colors } = useTheme();
  const showToast = useToastStore((s) => s.show);
  const accounts = useAccountStore(useShallow((s) => s.accounts));
  const bySymbol = useInstrumentsStore((s) => s.bySymbol);

  const [accountId, setAccountId] = useState<string | null>(null);
  const [stats, setStats] = useState<ReportStats>(EMPTY_STATS);
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<NormalisedError | null>(null);

  const [fromText, setFromText] = useState('');
  const [toText, setToText] = useState('');
  const [exporting, setExporting] = useState<ExportKind | null>(null);

  const load = useCallback(async (scope: string | null) => {
    const [s, o] = await Promise.allSettled([reportsApi.stats(scope), reportsApi.recentOrders(scope)]);
    if (s.status === 'fulfilled') setStats(s.value);
    if (o.status === 'fulfilled') setOrders(o.value);
    const failed = s.status === 'rejected' ? s.reason : o.status === 'rejected' ? o.reason : null;
    setError(failed ? (isNormalisedError(failed) ? failed : normaliseError(failed, 'reports.load')) : null);
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => {
    setLoading(true);
    void load(accountId);
  }, [accountId, load]);

  const currency = useMemo(() => reportCurrency(accounts, accountId), [accountId, accounts]);
  const range = rangeError(fromText, toText);

  const runExport = async (kind: ExportKind, file: string): Promise<void> => {
    if (exporting || range) return;
    setExporting(kind);
    try {
      const params = exportParams({
        accountId,
        from: fromText.trim() ? parseDay(fromText) : null,
        to: toText.trim() ? parseDay(toText) : null,
      });
      const csv = await reportsApi.exportCsv(kind, params);
      if (csv.length > MAX_SHARE_CHARS) {
        showToast({
          tone: 'warning',
          title: 'Too large to share from the phone',
          message: 'Narrow the date range or pick one account, then export again.',
        });
        return;
      }
      await Share.share({ title: file, message: csv });
    } catch (err) {
      const e = isNormalisedError(err) ? err : normaliseError(err, `reports.export.${kind}`);
      showToast({ tone: 'down', title: 'Export failed', message: e.message });
    } finally {
      setExporting(null);
    }
  };

  const pnl = stats.netPnl;
  const pnlText = currency ? formatSignedMoney(pnl, currency) : plainSigned(pnl);

  return (
    <Screen sunken edges={['top']}>
      <Header title="Reports" subtitle="Activity, P&L and performance" left={<DrawerButton />} />
      <KeyboardAvoider style={styles.flex}>
        <ScrollView
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                void load(accountId);
              }}
              tintColor={colors.accent}
            />
          }
        >
          {accounts.length > 1 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
              <Chip label="All accounts" active={accountId === null} onPress={() => setAccountId(null)} />
              {accounts.map((a) => (
                <Chip
                  key={a.id}
                  label={`${a.nickname || a.accountNumber}${a.baseCurrency ? ` · ${a.baseCurrency}` : ''}`}
                  active={accountId === a.id}
                  onPress={() => setAccountId(a.id)}
                />
              ))}
            </ScrollView>
          ) : null}

          {error ? <Banner tone="danger" message={error.message} /> : null}

          <View style={styles.grid}>
            <Stat label="Realized P&L" value={loading ? '—' : pnlText} tone={pnl >= 0 ? 'up' : 'down'} />
            <Stat label="Win rate" value={loading ? '—' : `${winRate(stats)}%`} />
            <Stat label="Winners" value={loading ? '—' : String(stats.wins)} tone="up" />
            <Stat label="Losers" value={loading ? '—' : String(stats.losses)} tone="down" />
          </View>
          {!currency && !loading ? (
            <AppText variant="micro" tone="tertiary">
              Your accounts hold different currencies, so the total is shown without one — pick an account for its own.
            </AppText>
          ) : null}

          <View style={[styles.links, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <QuickLink title="Order History" note="All filled, cancelled, rejected orders" onPress={() => navigation.navigate('Orders')} />
            <QuickLink title="Wallet Ledger" note="Deposits, withdrawals, fees, P&L" onPress={() => navigation.navigate('Funds', { view: 'history' })} divider />
            <QuickLink title="Price Alerts" note="Create custom price notifications" onPress={() => navigation.navigate('Alerts')} divider />
          </View>

          <SectionTitle>Export your data</SectionTitle>
          <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <AppText variant="caption" tone="secondary">
              CSV files for tax or record-keeping —{' '}
              {accountId
                ? `account ${accounts.find((a) => a.id === accountId)?.accountNumber ?? ''}`
                : 'all accounts'}
              , filtered by the dates below. They open in the share sheet: save to Files or Drive, or mail them.
            </AppText>
            <View style={styles.dates}>
              <View style={styles.flex}>
                <TextField label="From" value={fromText} onChange={setFromText} placeholder="dd/mm/yyyy" keyboardType="numbers-and-punctuation" />
              </View>
              <View style={styles.flex}>
                <TextField label="To" value={toText} onChange={setToText} placeholder="dd/mm/yyyy" keyboardType="numbers-and-punctuation" />
              </View>
            </View>
            {range ? (
              <AppText variant="micro" tone="down">
                {range}
              </AppText>
            ) : null}
            {fromText || toText ? (
              <Pressable
                onPress={() => {
                  setFromText('');
                  setToText('');
                }}
                hitSlop={8}
                accessibilityRole="button"
              >
                <AppText variant="caption" tone="secondary" weight="600">
                  Clear dates
                </AppText>
              </Pressable>
            ) : null}
            <View style={styles.exports}>
              {EXPORTS.map((x) => (
                <Button
                  key={x.kind}
                  label={x.label}
                  variant="secondary"
                  size="sm"
                  loading={exporting === x.kind}
                  disabled={!!range || (exporting !== null && exporting !== x.kind)}
                  onPress={() => void runExport(x.kind, x.file)}
                />
              ))}
            </View>
          </View>

          <SectionTitle>Recent Order Activity</SectionTitle>
          <View style={[styles.list, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            {loading ? (
              <AppText variant="caption" tone="tertiary" style={styles.center}>
                Loading…
              </AppText>
            ) : orders.length === 0 ? (
              <View style={styles.center}>
                <AppText variant="caption" tone="secondary">
                  No trades yet
                </AppText>
                <Pressable onPress={() => navigation.getParent()?.navigate('Trade')} accessibilityRole="link">
                  <AppText variant="caption" tone="accent" weight="600">
                    Start trading →
                  </AppText>
                </Pressable>
              </View>
            ) : (
              orders.slice(0, 50).map((o, i) => (
                <ActivityRow key={o.id} order={o} precision={bySymbol[o.symbol]?.pricePrecision ?? 2} divider={i > 0} />
              ))
            )}
          </View>
        </ScrollView>
      </KeyboardAvoider>
    </Screen>
  );
};

const Stat = ({ label, value, tone }: { label: string; value: string; tone?: 'up' | 'down' }): React.JSX.Element => {
  const { colors } = useTheme();
  return (
    <View style={[styles.stat, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <AppText variant="micro" tone="tertiary" weight="700" uppercase>
        {label}
      </AppText>
      <AppText variant="title" weight="700" numeric tone={tone} numberOfLines={1} adjustsFontSizeToFit>
        {value}
      </AppText>
    </View>
  );
};

const QuickLink = ({
  title,
  note,
  onPress,
  divider = false,
}: {
  title: string;
  note: string;
  onPress: () => void;
  divider?: boolean;
}): React.JSX.Element => {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      android_ripple={{ color: colors.surfaceSunken }}
      style={[styles.link, divider ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border } : null]}
      accessibilityRole="button"
    >
      <View style={styles.flex}>
        <AppText variant="label" weight="600">
          {title}
        </AppText>
        <AppText variant="micro" tone="tertiary">
          {note}
        </AppText>
      </View>
      <AppText variant="caption" tone="tertiary">
        ›
      </AppText>
    </Pressable>
  );
};

const ActivityRow = ({ order, precision, divider }: { order: Order; precision: number; divider: boolean }): React.JSX.Element => {
  const { colors } = useTheme();
  const isBuy = order.side === ORDER_SIDE.BUY;
  const qty = order.filledQuantity && order.filledQuantity !== '0' ? order.filledQuantity : order.quantity;
  const price = order.averageFillPrice ?? order.price;
  const status = String(order.status).toUpperCase();
  return (
    <View style={[styles.row, divider ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border } : null]}>
      <View style={styles.flex}>
        <View style={styles.rowTitle}>
          <AppText variant="label" weight="700">
            {order.symbol}
          </AppText>
          <AppText variant="caption" weight="700" tone={isBuy ? 'up' : 'down'}>
            {order.side}
          </AppText>
          <AppText variant="micro" tone="tertiary" uppercase>
            {order.type}
          </AppText>
        </View>
        <AppText variant="micro" tone="tertiary" numeric>
          {formatDateTime(order.createdAt)}
        </AppText>
      </View>
      <View style={styles.rowRight}>
        <AppText variant="caption" numeric>
          {`${qty} @ ${price ? formatPrice(price, precision) : '—'}`}
        </AppText>
        <AppText variant="micro" weight="700" tone={orderStatusTone(status)} uppercase>
          {status}
        </AppText>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  body: { padding: spacing.md, gap: spacing.md, paddingBottom: spacing.xxl * 2 },
  chips: { gap: spacing.xs, paddingRight: spacing.md },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  stat: {
    flexBasis: '48%',
    flexGrow: 1,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    padding: spacing.md,
    gap: spacing.xs,
  },
  links: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, overflow: 'hidden' },
  link: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.md },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, padding: spacing.md, gap: spacing.md },
  dates: { flexDirection: 'row', gap: spacing.md },
  exports: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  list: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, overflow: 'hidden' },
  center: { alignItems: 'center', textAlign: 'center', padding: spacing.xl, gap: spacing.xs },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.md },
  rowTitle: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.xs },
  rowRight: { alignItems: 'flex-end', gap: 2 },
});
