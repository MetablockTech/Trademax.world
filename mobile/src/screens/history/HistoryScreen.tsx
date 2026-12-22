import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  FlatList,
  Modal,
  Pressable,
  RefreshControl,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { DrawerButton } from '@/components/common/DrawerButton';
import { EmptyState, ErrorView, LoadingView } from '@/components/common/Feedback';
import { LeaderRow } from '@/components/common/LeaderRow';
import { CalendarIcon, PeriodIcon, SortIcon } from '@/components/common/MenuIcons';
import { Screen } from '@/components/common/Screen';
import { DeskTag, ProfitReversedTag } from '@/components/common/DeskTag';
import { AppText } from '@/components/common/Text';
import { fontSize, radius, spacing } from '@/constants/theme';
import { closeReasonLabel, ORDER_SIDE } from '@/constants/trading';
import { useTheme } from '@/hooks/useTheme';
import { selectCurrency, useAccountStore } from '@/store/accountStore';
import {
  resolveWindow,
  type DateWindow,
  summarise,
  summariseOrders,
  toDeals,
  useHistoryStore,
  type Deal,
  type HistoryRange,
  type HistoryTab,
} from '@/store/historyStore';
import { useInstrumentsStore } from '@/store/instrumentsStore';
import type { Order, Trade } from '@/types/trading';
import { toNumber } from '@/utils/decimal';
import { formatPrice } from '@/utils/format';

const TABS: readonly { value: HistoryTab; label: string }[] = [
  { value: 'positions', label: 'Positions' },
  { value: 'orders', label: 'Orders' },
  { value: 'deals', label: 'Deals' },
];

/**
 * Rolling windows, and labelled as such. "Last week" is the last seven days,
 * not Monday-to-now — on a Monday morning a calendar week is nearly empty,
 * which is exactly when a trader is reviewing the week they just had.
 */
const RANGES: readonly {
  value: HistoryRange;
  label: string;
  icon: 'today' | 'week' | 'month' | 'quarter' | 'custom';
}[] = [
  { value: 'today', label: 'Today', icon: 'today' },
  { value: 'week', label: 'Last week', icon: 'week' },
  { value: 'month', label: 'Last month', icon: 'month' },
  { value: 'quarter', label: 'Last 3 months', icon: 'quarter' },
  { value: 'custom', label: 'Custom period', icon: 'custom' },
];

const DAY_MS = 86_400_000;

/** dd/MM/yy — the compact form a terminal prints a range in. */
const shortDate = (d: Date): string => {
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${String(d.getFullYear()).slice(-2)}`;
};

/** yyyy.MM.dd HH:mm:ss — the stamp on every execution row. */
const stamp = (value: string | null | undefined): string => {
  const d = new Date(String(value));
  if (!Number.isFinite(d.getTime())) return '—';
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

/**
 * dd/mm/yy back into a Date, or null.
 *
 * Strict on purpose. `new Date('31/02/26')` rolls silently into March, so a
 * typo would quietly select a period the trader never asked for and the
 * empty list that followed would look like missing history. Anything that
 * does not round-trip is refused instead.
 */
const parseShortDate = (raw: string): Date | null => {
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(raw.trim());
  if (!m) return null;
  const day = Number(m[1]);
  const month = Number(m[2]);
  const year = Number(m[3]) < 100 ? 2000 + Number(m[3]) : Number(m[3]);
  const d = new Date(year, month - 1, day);
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) return null;
  return d;
};

/** Plain two decimals. The sign rides on the number, the colour repeats it. */
const money = (n: number): string => (Number.isFinite(n) ? n.toFixed(2) : '0.00');

/**
 * Account history — positions, orders and deals.
 *
 * Three tabs rather than one list, because they answer different questions.
 * "Did my order actually go through?" is an ORDERS question and has no answer
 * anywhere else: a rejected order never becomes a position or a deal.
 *
 * The summary sits above the list, laid out as a statement with leader dots,
 * because the first thing a trader wants from a period is its net figure —
 * scrolling past two hundred rows to find it is the wrong default.
 */
export const HistoryScreen = (): React.JSX.Element => {
  const { colors } = useTheme();

  const accountId = useAccountStore((s) => s.selectedId);
  const currency = useAccountStore(selectCurrency);

  const tab = useHistoryStore((s) => s.tab);
  const trades = useHistoryStore((s) => s.trades);
  const orders = useHistoryStore((s) => s.orders);
  const openPositions = useHistoryStore((s) => s.openPositions);
  const deposits = useHistoryStore((s) => s.deposits);
  const serverSummary = useHistoryStore((s) => s.serverSummary);
  const range = useHistoryStore((s) => s.range);
  const customWindow = useHistoryStore((s) => s.customWindow);
  const loading = useHistoryStore((s) => s.loading);
  const refreshing = useHistoryStore((s) => s.refreshing);
  const error = useHistoryStore((s) => s.error);
  const setTab = useHistoryStore((s) => s.setTab);
  const setRange = useHistoryStore((s) => s.setRange);
  const fetch = useHistoryStore((s) => s.fetch);

  const bySymbol = useInstrumentsStore((s) => s.bySymbol);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [newestFirst, setNewestFirst] = useState(true);
  /** The custom-period editor, open only while its row is being used. */
  const [editingCustom, setEditingCustom] = useState(false);
  const [fromText, setFromText] = useState('');
  const [toText, setToText] = useState('');

  const insets = useSafeAreaInsets();

  useEffect(() => {
    if (accountId) void fetch(accountId);
  }, [accountId, fetch]);

  const summary = useMemo(() => summarise(trades), [trades]);
  const orderSummary = useMemo(() => summariseOrders(orders), [orders]);
  const deals = useMemo(() => toDeals(trades, openPositions), [trades, openPositions]);

  const activeRange = RANGES.find((r) => r.value === range);

  /**
   * The window the chosen period resolves to, and how many days it spans.
   *
   * Both are shown. A period button that says only "Last week" cannot explain
   * an empty list — and an empty list under a misread period is the single
   * most common way history looks broken when it is not.
   */
  const windowNow = useMemo(
    () => resolveWindow(range, customWindow ?? undefined),
    [customWindow, range],
  );
  const spanDays = Math.max(
    1,
    Math.round((windowNow.to.getTime() - windowNow.from.getTime()) / DAY_MS),
  );

  // The server aggregates over the WHOLE period; the rows are one page. Prefer
  // its figure, and fall back to the page only when it did not send one.
  const netPnl = serverSummary?.netPnl ?? summary.netPnl;

  /**
   * What the period did to the account.
   *
   * Profit + Deposit + Swap + Commission, the way a statement adds up, so the
   * figure can be checked by eye against the four rows above it. Swap and
   * commission already arrive signed as costs, so they are added rather than
   * subtracted — subtracting them again would double the charge.
   */
  const balance = netPnl + deposits + summary.totalSwap + summary.totalCommission;

  const handleRefresh = useCallback(() => {
    if (accountId) void fetch(accountId, { refresh: true });
  }, [accountId, fetch]);

  const closePicker = useCallback(() => {
    setPicking(false);
    setEditingCustom(false);
  }, []);

  const choose = useCallback(
    (value: HistoryRange) => {
      // Custom opens its editor instead of selecting straight away — there
      // is nothing to select until two dates exist.
      if (value === 'custom') {
        const seed = customWindow ?? resolveWindow('today');
        setFromText(shortDate(seed.from));
        setToText(shortDate(seed.to));
        setEditingCustom(true);
        return;
      }
      setRange(value);
      closePicker();
    },
    [closePicker, customWindow, setRange],
  );

  /** Both dates, valid, and in order — or the button stays off. */
  const customDraft = useMemo((): DateWindow | null => {
    const from = parseShortDate(fromText);
    const to = parseShortDate(toText);
    if (!from || !to) return null;
    const start = new Date(from.getFullYear(), from.getMonth(), from.getDate(), 0, 0, 0, 0);
    const end = new Date(to.getFullYear(), to.getMonth(), to.getDate(), 23, 59, 59, 999);
    return end.getTime() < start.getTime() ? null : { from: start, to: end };
  }, [fromText, toText]);

  const applyCustom = useCallback(() => {
    if (!customDraft) return;
    setRange('custom', customDraft);
    closePicker();
  }, [closePicker, customDraft, setRange]);

  const precisionFor = useCallback(
    (symbol: string) => bySymbol[symbol]?.pricePrecision ?? 2,
    [bySymbol],
  );

  /**
   * Blue for a buy and for money made, red for a sell and for money lost.
   *
   * This is the terminal's convention and it is deliberately NOT the app's
   * green/red up-down pair: here the colour says which SIDE a deal was, not
   * which way a price moved. `accent` is the palette's own blue, so nothing
   * new is invented for this screen.
   */
  const sideColour = useCallback(
    (isBuy: boolean) => (isBuy ? colors.positive : colors.down),
    [colors],
  );
  const moneyColour = useCallback(
    (n: number) => (n > 0 ? colors.positive : n < 0 ? colors.down : colors.textSecondary),
    [colors],
  );

  /* ── Rows ──────────────────────────────────────────────────────────── */

  const renderTrade = useCallback(
    ({ item }: { item: Trade }) => {
      const precision = precisionFor(item.symbol);
      const pnl = toNumber(item.realizedPnl);
      const isBuy = item.side === ORDER_SIDE.BUY;
      const open = expanded === item.id;

      return (
        <Pressable
          onPress={() => setExpanded(open ? null : item.id)}
          android_ripple={{ color: colors.surfaceSunken }}
          style={[styles.row, { borderBottomColor: colors.border }]}
        >
          <View style={styles.line}>
            <AppText style={styles.rowTitle} weight="600" numberOfLines={1}>
              {item.symbol},{' '}
              <AppText style={[styles.rowTitle, { color: sideColour(isBuy) }]} weight="600">
                {isBuy ? 'buy' : 'sell'}
              </AppText>
            </AppText>
            {item.placedByDesk ? <DeskTag /> : null}
            {item.profitReversal ? <ProfitReversedTag /> : null}
            <AppText style={styles.stamp} tone="tertiary" numeric>
              {stamp(item.closedAt)}
            </AppText>
          </View>

          <View style={styles.line}>
            <AppText style={styles.rowSub} tone="secondary" numeric numberOfLines={1}>
              {item.quantity} {formatPrice(item.entryPrice, precision)} →{' '}
              {formatPrice(item.exitPrice, precision)}
            </AppText>
            <AppText style={[styles.rowMoney, { color: moneyColour(pnl) }]} weight="600" numeric>
              {money(pnl)}
            </AppText>
          </View>

          {/* Costs are one tap away rather than always on screen — they matter
              when reconciling, not when scanning. */}
          {open ? (
            <View style={[styles.detail, { borderTopColor: colors.border }]}>
              <Detail label="Position" value={item.id.slice(-10)} />
              <Detail label="Opened" value={stamp(item.openedAt)} />
              <Detail label="Volume" value={String(item.quantity)} />
              <Detail label="Swap" value={money(toNumber(item.swap))} />
              <Detail label="Commission" value={money(toNumber(item.commission))} />
              {item.closeReason ? (
                <Detail label="Closed by" value={closeReasonLabel(item.closeReason)} />
              ) : null}
              {item.profitReversal ? (
                <>
                  <Detail label="Profit reversed" value={`−${item.profitReversal.amount} ${item.profitReversal.currency}`.trim()} />
                  {item.profitReversal.reason ? <Detail label="Reason" value={item.profitReversal.reason} /> : null}
                </>
              ) : null}
            </View>
          ) : null}
        </Pressable>
      );
    },
    [colors, expanded, moneyColour, precisionFor, sideColour],
  );

  const renderOrder = useCallback(
    ({ item }: { item: Order }) => {
      const precision = precisionFor(item.symbol);
      const isBuy = item.side === ORDER_SIDE.BUY;
      const status = String(item.status).toUpperCase();
      const open = expanded === item.id;
      // Only FILLED is a success. Everything else is either still waiting or
      // never became a trade, and those must not read the same.
      const statusColour =
        status === 'FILLED'
          ? colors.positive
          : status === 'REJECTED' || status === 'CANCELLED' || status === 'CANCELED'
            ? colors.down
            : colors.textTertiary;

      return (
        <Pressable
          onPress={() => setExpanded(open ? null : item.id)}
          android_ripple={{ color: colors.surfaceSunken }}
          style={[styles.row, { borderBottomColor: colors.border }]}
        >
          <View style={styles.line}>
            <AppText style={styles.rowTitle} weight="600" numberOfLines={1}>
              {item.symbol},{' '}
              <AppText style={[styles.rowTitle, { color: sideColour(isBuy) }]} weight="600">
                {isBuy ? 'buy' : 'sell'} {String(item.type).toLowerCase()}
              </AppText>
            </AppText>
            {item.placedByDesk ? <DeskTag /> : null}
            <AppText style={styles.stamp} tone="tertiary" numeric>
              {stamp(item.createdAt)}
            </AppText>
          </View>

          <View style={styles.line}>
            <AppText style={styles.rowSub} tone="secondary" numeric numberOfLines={1}>
              {item.filledQuantity} / {item.quantity} at{' '}
              {item.price ? formatPrice(item.price, precision) : 'market'}
            </AppText>
            <AppText style={[styles.rowStatus, { color: statusColour }]} weight="700">
              {status}
            </AppText>
          </View>

          {open ? (
            <View style={[styles.detail, { borderTopColor: colors.border }]}>
              <Detail label="Order" value={item.id.slice(-10)} />
              <Detail
                label="S / L"
                value={item.stopLoss ? formatPrice(item.stopLoss, precision) : '—'}
              />
              <Detail
                label="T / P"
                value={item.takeProfit ? formatPrice(item.takeProfit, precision) : '—'}
              />
              <Detail
                label="Avg fill"
                value={item.averageFillPrice ? formatPrice(item.averageFillPrice, precision) : '—'}
              />
              {/* The reason is the whole point of this tab for a rejected
                  order — without it the row says REJECTED and nothing else. */}
              {item.rejectReason ? <Detail label="Reason" value={item.rejectReason} /> : null}
            </View>
          ) : null}
        </Pressable>
      );
    },
    [colors, expanded, precisionFor, sideColour],
  );

  const renderDeal = useCallback(
    ({ item }: { item: Deal }) => {
      const precision = precisionFor(item.symbol);
      const isBuy = item.side === ORDER_SIDE.BUY;

      return (
        <View style={[styles.row, { borderBottomColor: colors.border }]}>
          <View style={styles.line}>
            <AppText style={styles.rowTitle} weight="600" numberOfLines={1}>
              {item.symbol},{' '}
              <AppText style={[styles.rowTitle, { color: sideColour(isBuy) }]} weight="600">
                {isBuy ? 'buy' : 'sell'}, {item.direction}
              </AppText>
            </AppText>
            <AppText style={styles.stamp} tone="tertiary" numeric>
              {stamp(item.at)}
            </AppText>
          </View>

          <View style={styles.line}>
            <AppText style={styles.rowSub} tone="secondary" numeric numberOfLines={1}>
              {item.quantity} at {formatPrice(item.price, precision)}
            </AppText>
            {/* An entry books no money. A 0.00 there would read as a
                break-even trade rather than as "nothing settled yet". */}
            {item.profit === null ? null : (
              <AppText
                style={[styles.rowMoney, { color: moneyColour(item.profit) }]}
                weight="600"
                numeric
              >
                {money(item.profit)}
              </AppText>
            )}
          </View>
        </View>
      );
    },
    [colors, moneyColour, precisionFor, sideColour],
  );

  /* ── Per-tab list config ───────────────────────────────────────────── */

  const list = useMemo(() => {
    if (tab === 'orders') {
      return {
        data: orders as readonly unknown[],
        keyExtractor: (o: unknown) => (o as Order).id,
        renderItem: renderOrder as (info: { item: never }) => React.JSX.Element,
        empty: 'No orders in this period',
      };
    }
    if (tab === 'deals') {
      return {
        data: deals as readonly unknown[],
        keyExtractor: (d: unknown) => (d as Deal).id,
        renderItem: renderDeal as (info: { item: never }) => React.JSX.Element,
        empty: 'No deals in this period',
      };
    }
    return {
      data: trades as readonly unknown[],
      keyExtractor: (t: unknown) => (t as Trade).id,
      renderItem: renderTrade as (info: { item: never }) => React.JSX.Element,
      // An open position is not missing from this tab, it is not finished. Say
      // so, or an empty list next to a filled order reads as lost data.
      empty:
        openPositions.length > 0
          ? `No CLOSED positions in this period. ${openPositions.length} still open — they appear here once closed.`
          : 'No closed positions in this period',
    };
  }, [deals, openPositions, orders, renderDeal, renderOrder, renderTrade, tab, trades]);

  /**
   * Newest first by default, oldest first on demand.
   *
   * Deals are derived oldest-first and the other two arrive newest-first, so
   * each is brought to a known order before the toggle is applied — otherwise
   * the same button would mean opposite things on different tabs.
   */
  const rows = useMemo(() => {
    const base = list.data as unknown[];
    const newest = tab === 'deals' ? [...base].reverse() : [...base];
    return (newestFirst ? newest : newest.reverse()) as never[];
  }, [list.data, newestFirst, tab]);

  const isEmpty = rows.length === 0;

  return (
    <Screen>
      {/* Header — title over the scope it covers, controls on the right. */}
      <View style={[styles.header, { borderBottomColor: colors.border }]}>
        <DrawerButton />
        <View style={styles.headerText}>
          <AppText variant="title">History</AppText>
          <AppText variant="caption" tone="tertiary">
            All symbols · {currency}
          </AppText>
        </View>

        <Pressable
          onPress={() => setNewestFirst((v) => !v)}
          hitSlop={8}
          android_ripple={{ color: colors.surfaceSunken, borderless: true }}
          accessibilityRole="button"
          accessibilityLabel={
            newestFirst
              ? 'Showing newest first. Switch to oldest first.'
              : 'Showing oldest first. Switch to newest first.'
          }
        >
          <SortIcon color={newestFirst ? colors.textSecondary : colors.accent} />
        </Pressable>

        {/* The calendar carries the span in days, so the period is legible
            without opening anything. */}
        <Pressable
          onPress={() => setPicking((v) => !v)}
          hitSlop={8}
          android_ripple={{ color: colors.surfaceSunken, borderless: true }}
          accessibilityRole="button"
          accessibilityLabel={`Period: ${activeRange?.label ?? 'custom'}, ${shortDate(windowNow.from)} to ${shortDate(windowNow.to)}. Change it.`}
        >
          <CalendarIcon color={picking ? colors.accent : colors.textSecondary} days={spanDays} />
        </Pressable>
      </View>

      {/* The period list, as a panel that FLOATS over the screen rather
          than a strip that pushes it down.

          Anchored under the button that opened it, so the eye does not
          have to find it again, and left deliberately narrow: the longest
          thing in it is a date range, and a full-width menu over a list of
          numbers reads as the screen having changed rather than as a
          control being open. */}
      <Modal visible={picking} transparent animationType="fade" onRequestClose={closePicker}>
        {/* Anywhere outside dismisses. A menu with no way out but the one
            row you did not want is a trap. */}
        <Pressable style={styles.backdrop} onPress={closePicker} accessibilityLabel="Close" />

        <View
          style={[
            styles.panel,
            {
              top: insets.top + spacing.sm,
              backgroundColor: colors.surfaceAlt,
              borderColor: colors.borderStrong,
            },
          ]}
        >
          {RANGES.map((option, index) => {
            const w = resolveWindow(option.value, customWindow ?? undefined);
            const active = option.value === range;
            const span =
              option.value === 'today'
                ? shortDate(w.from)
                : `${shortDate(w.from)} - ${shortDate(w.to)}`;

            return (
              <Pressable
                key={option.value}
                onPress={() => choose(option.value)}
                android_ripple={{ color: colors.surfaceSunken }}
                style={[
                  styles.periodRow,
                  index > 0 ? { borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth } : null,
                ]}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                accessibilityLabel={`${option.label}, ${span}`}
              >
                <PeriodIcon kind={option.icon} color={colors.textSecondary} />

                <View style={styles.periodText}>
                  <AppText style={styles.periodLabel} weight="500" numberOfLines={1}>
                    {option.label}
                  </AppText>
                  <AppText style={styles.periodSpan} tone="tertiary" numeric numberOfLines={1}>
                    {span}
                  </AppText>
                </View>

                {/* A tick, not a highlighted row. The selected period is one
                    fact about the list; painting its whole row makes it look
                    like the thing under the finger. */}
                {active ? (
                  <AppText style={[styles.tick, { color: colors.accent }]} weight="700">
                    ✓
                  </AppText>
                ) : null}
              </Pressable>
            );
          })}

          {/* Two dates, typed. There is no date-picker component in this app
              and adding one for a control used once a month is not a trade
              worth making — but the row has to actually work, so it takes
              the same dd/mm/yy the rows above print. */}
          {editingCustom ? (
            <View style={[styles.customBox, { borderTopColor: colors.border }]}>
              <View style={styles.customFields}>
                <TextInput
                  value={fromText}
                  onChangeText={setFromText}
                  placeholder="dd/mm/yy"
                  placeholderTextColor={colors.textTertiary}
                  keyboardType="numbers-and-punctuation"
                  autoCorrect={false}
                  style={[styles.customInput, { color: colors.text, borderColor: colors.borderStrong }]}
                  accessibilityLabel="From date"
                />
                <AppText style={styles.periodSpan} tone="tertiary">
                  to
                </AppText>
                <TextInput
                  value={toText}
                  onChangeText={setToText}
                  placeholder="dd/mm/yy"
                  placeholderTextColor={colors.textTertiary}
                  keyboardType="numbers-and-punctuation"
                  autoCorrect={false}
                  style={[styles.customInput, { color: colors.text, borderColor: colors.borderStrong }]}
                  accessibilityLabel="To date"
                />
              </View>

              <Pressable
                onPress={applyCustom}
                disabled={!customDraft}
                android_ripple={{ color: colors.surfaceSunken }}
                style={[
                  styles.apply,
                  { backgroundColor: customDraft ? colors.accent : colors.surfaceSunken },
                ]}
                accessibilityRole="button"
                accessibilityLabel="Apply custom period"
              >
                <AppText
                  style={styles.applyLabel}
                  weight="700"
                  tone={customDraft ? 'onAccent' : 'tertiary'}
                >
                  Apply
                </AppText>
              </Pressable>

              {/* Said only once something is typed — a validation note under
                  an empty box is noise, not help. */}
              {!customDraft && (fromText.trim() !== '' || toText.trim() !== '') ? (
                <AppText style={styles.periodSpan} tone="down">
                  Two dates as dd/mm/yy, the first not after the second.
                </AppText>
              ) : null}
            </View>
          ) : null}
        </View>
      </Modal>

      {/* Tabs */}
      <View style={[styles.tabs, { borderBottomColor: colors.border }]}>
        {TABS.map((t) => {
          const active = t.value === tab;
          return (
            <Pressable
              key={t.value}
              onPress={() => {
                setTab(t.value);
                setExpanded(null);
              }}
              style={[styles.tab, { borderBottomColor: active ? colors.accent : 'transparent' }]}
              android_ripple={{ color: colors.surfaceSunken }}
            >
              <AppText
                variant="label"
                tone={active ? 'default' : 'tertiary'}
                weight={active ? '700' : '500'}
                uppercase
              >
                {t.label}
              </AppText>
            </Pressable>
          );
        })}
      </View>

      {/* Summary — the ORDERS tab counts instructions, the other two count
          money, so they cannot share one block. */}
      <View
        style={[styles.summary, { backgroundColor: colors.surface, borderBottomColor: colors.border }]}
      >
        {tab === 'orders' ? (
          <>
            <LeaderRow
              label="Filled"
              value={String(orderSummary.filled)}
              tint={colors.positive}
            />
            <LeaderRow
              label="Canceled"
              value={String(orderSummary.canceled)}
              tint={colors.down}
            />
            <LeaderRow
              label="Total"
              value={String(orderSummary.total)}
            />
          </>
        ) : (
          <>
            <LeaderRow
              label="Profit"
              value={money(netPnl)}
              tint={moneyColour(netPnl)}
            />
            {/* Read from the wallet ledger and clipped to this window — a
                fabricated 0.00 here would claim no deposit happened, which is
                a different thing from not knowing. */}
            <LeaderRow
              label="Deposit"
              value={money(deposits)}
            />
            <LeaderRow
              label="Swap"
              value={money(summary.totalSwap)}
            />
            <LeaderRow
              label="Commission"
              value={money(summary.totalCommission)}
            />
            <View style={[styles.rule, { backgroundColor: colors.border }]} />
            <LeaderRow
              label="Balance"
              value={money(balance)}
              tint={moneyColour(balance)}
            />
          </>
        )}
      </View>

      {loading && isEmpty ? (
        <LoadingView label="Loading history" />
      ) : error && isEmpty ? (
        <ErrorView error={error} onRetry={handleRefresh} />
      ) : (
        <FlatList
          data={rows}
          keyExtractor={list.keyExtractor as (item: never) => string}
          renderItem={list.renderItem}
          // Rows can expand, so no fixed-height fast path here; the window
          // stays small instead.
          initialNumToRender={12}
          windowSize={7}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={handleRefresh}
              tintColor={colors.accent}
            />
          }
          ListEmptyComponent={
            <EmptyState
              title={list.empty}
              message={`Covering ${shortDate(windowNow.from)} - ${shortDate(windowNow.to)}. Tap the calendar above for a longer period.`}
            />
          }
          contentContainerStyle={isEmpty ? styles.emptyList : undefined}
        />
      )}
    </Screen>
  );
};

const Detail = ({ label, value }: { label: string; value: string }): React.JSX.Element => (
  <View style={styles.detailRow}>
    <AppText variant="micro" tone="tertiary">
      {label}
    </AppText>
    <AppText variant="micro" numeric>
      {value}
    </AppText>
  </View>
);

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

  backdrop: { ...StyleSheet.absoluteFillObject },
  panel: {
    position: 'absolute',
    right: spacing.md,
    minWidth: 268,
    maxWidth: '82%',
    borderRadius: radius.lg * 2,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    // Raised off a black page. On OLED a surface step alone is subtle, so
    // the shadow is what says "this is over the list, not part of it".
    elevation: 12,
    shadowColor: '#000',
    shadowOpacity: 0.5,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
  },
  periodRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.lg,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md + 2,
  },
  periodText: { flex: 1, gap: 1 },
  periodLabel: { fontSize: fontSize.large },
  periodSpan: { fontSize: fontSize.small },
  customBox: {
    borderTopWidth: StyleSheet.hairlineWidth,
    padding: spacing.lg,
    gap: spacing.md,
  },
  customFields: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  customInput: {
    flex: 1,
    height: 38,
    paddingHorizontal: spacing.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    fontSize: fontSize.medium,
    fontVariant: ['tabular-nums'],
  },
  apply: {
    alignItems: 'center',
    paddingVertical: spacing.md,
    borderRadius: radius.md,
  },
  applyLabel: { fontSize: fontSize.medium },
  tick: { fontSize: fontSize.large },

  tabs: { flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth },
  tab: { flex: 1, alignItems: 'center', paddingVertical: spacing.sm, borderBottomWidth: 2 },

  summary: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 3,
  },
  rule: { height: StyleSheet.hairlineWidth, marginVertical: 2 },

  row: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 3,
  },
  line: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  rowTitle: { fontSize: fontSize.medium, flexShrink: 1 },
  rowSub: { fontSize: fontSize.small, flexShrink: 1 },
  rowMoney: { fontSize: fontSize.medium },
  rowStatus: { fontSize: fontSize.tiny, letterSpacing: 0.4 },
  stamp: { fontSize: fontSize.tiny },

  detail: {
    marginTop: spacing.sm,
    paddingTop: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 4,
  },
  detailRow: { flexDirection: 'row', justifyContent: 'space-between' },

  emptyList: { flexGrow: 1 },
});
