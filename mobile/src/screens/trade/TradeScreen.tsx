import { useNavigation, type NavigationProp } from '@react-navigation/native';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Linking,
  Pressable,
  RefreshControl,
  SectionList,
  StyleSheet,
  Text,
  View,
  type SectionListRenderItem,
} from 'react-native';
import { useShallow } from 'zustand/react/shallow';

import { AccountSwitcher } from '@/components/accounts/AccountSwitcher';
import { ConnectionPill } from '@/components/common/ConnectionPill';
import { DrawerButton } from '@/components/common/DrawerButton';
import { Banner, EmptyState, LoadingView } from '@/components/common/Feedback';
import { FundsIcon } from '@/components/common/MenuIcons';
import { Screen, SectionBand } from '@/components/common/Screen';
import { TradeIcon } from '@/components/common/TabIcons';
import { PendingOrderRow } from '@/components/orders/PendingOrderRow';
import { PositionActionsSheet } from '@/components/positions/PositionActionsSheet';
import { PositionRow } from '@/components/positions/PositionRow';
import { AccountSummary } from '@/components/trade/AccountSummary';
import { useAlgoLink } from '@/hooks/useAlgoLink';
import { spacing } from '@/constants/theme';
import { useAccountBalance } from '@/hooks/useAccountBalance';
import { useSymbolSubscriptions } from '@/hooks/useQuote';
import { useTheme } from '@/hooks/useTheme';
import type { MainTabParamList } from '@/navigation/types';
import { selectCurrency, useAccountStore } from '@/store/accountStore';
import { useInstrumentsStore } from '@/store/instrumentsStore';
import { selectWorkingOrders, useOrdersStore } from '@/store/ordersStore';
import { usePositionsStore } from '@/store/positionsStore';
import type { Order, Position } from '@/types/trading';
import { toNumber } from '@/utils/decimal';
import { formatAge, formatSignedMoney } from '@/utils/format';

/** The tab navigator this screen's stack sits in — its siblings are the tabs. */
type TabNav = NavigationProp<MainTabParamList>;

/** A row is either an open position or a working order; its section says which. */
type Row = Position | Order;

interface Section {
  key: 'positions' | 'orders';
  title: string;
  /** The figure printed at the right of the band. */
  note: string;
  tint?: string;
  data: readonly Row[];
}

// Module scope, so the "wrong account" case hands down the SAME array every
// render. A fresh `[]` here would churn every memo and subscription below it
// for no reason.
const EMPTY_POSITIONS: readonly Position[] = [];
const EMPTY_ORDERS: readonly Order[] = [];

/**
 * The trading tab: account figures, open positions and working orders.
 *
 * One scrolling list with a band above each group, the way a terminal shows
 * it — not two tabs. Positions and orders are the same book seen at two
 * moments, and a pending order that is one tick from firing is exactly what a
 * trader needs to see while looking at the position it will hedge. Behind a
 * tab, it was invisible.
 *
 * This screen is also where the preservation rule becomes visible. When the
 * link drops it shows a banner and keeps every position on screen with the
 * time they were last confirmed — it never renders an empty book because a
 * fetch failed (spec 12).
 */
export const TradeScreen = (): React.JSX.Element => {
  const { colors } = useTheme();
  const algo = useAlgoLink();
  const navigation = useNavigation<TabNav>();

  const accountId = useAccountStore((s) => s.selectedId);
  const balance = useAccountBalance();
  const accountStatus = useAccountStore((s) => s.status);
  const currency = useAccountStore(selectCurrency);
  const refreshBalance = useAccountStore((s) => s.refreshBalance);

  const positions = usePositionsStore((s) => s.positions);
  const positionsAccountId = usePositionsStore((s) => s.accountId);
  const positionsStatus = usePositionsStore((s) => s.status);
  const lastConfirmedAt = usePositionsStore((s) => s.lastConfirmedAt);
  const pendingIds = usePositionsStore((s) => s.pendingIds);
  const fetchPositions = usePositionsStore((s) => s.fetch);
  const closePosition = usePositionsStore((s) => s.closePosition);
  const modifyPosition = usePositionsStore((s) => s.modifyPosition);

  // useShallow is not optional here. selectWorkingOrders filters, so it builds
  // a NEW array on every call even when nothing changed; zustand v5 compares
  // snapshots by identity, so React re-read it after each render, found a
  // different array, re-rendered, and hit "Maximum update depth exceeded"
  // before this screen could paint even once. Shallow comparison makes the
  // snapshot change only when the orders themselves do.
  const orders = useOrdersStore(useShallow(selectWorkingOrders));
  const ordersAccountId = useOrdersStore((s) => s.accountId);
  const ordersStatus = useOrdersStore((s) => s.status);
  const orderPendingIds = useOrdersStore((s) => s.pendingIds);
  const fetchOrders = useOrdersStore((s) => s.fetch);
  const cancelOrder = useOrdersStore((s) => s.cancel);

  const bySymbol = useInstrumentsStore((s) => s.bySymbol);

  const [selected, setSelected] = useState<Position | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  // Load on mount, and again whenever the account changes.
  //
  // This screen had no effect at all: the book arrived only if the trader
  // thought to pull down, so a freshly opened Trade tab was simply blank. It
  // is also what makes the account switcher work — selecting an account is
  // only a store write, and without this nothing would go and fetch its book.
  useEffect(() => {
    if (!accountId) return;
    void fetchPositions(accountId);
    void fetchOrders(accountId);
    void refreshBalance();
  }, [accountId, fetchPositions, fetchOrders, refreshBalance]);

  // Never show one account's book under another's name. Both stores record the
  // account their rows came from, and during a switch they still hold the
  // PREVIOUS account's rows while the new fetch is in flight — rendering those
  // would tell the trader they have positions they do not have.
  const positionsForAccount = positionsAccountId === accountId ? positions : EMPTY_POSITIONS;
  const ordersForAccount = ordersAccountId === accountId ? orders : EMPTY_ORDERS;

  // Keep marks flowing for every symbol the trader has exposure to, even
  // if none of them are in the visible watchlist.
  const exposedSymbols = useMemo(
    () =>
      Array.from(
        new Set([
          ...positionsForAccount.map((p) => p.symbol),
          ...ordersForAccount.map((o) => o.symbol),
        ]),
      ),
    [positionsForAccount, ordersForAccount],
  );
  useSymbolSubscriptions(exposedSymbols);

  const isStale = positionsStatus === 'stale' || ordersStatus === 'stale';
  const isLoading = positionsStatus === 'loading' && positionsForAccount.length === 0;

  const totalFloating = useMemo(
    () => positionsForAccount.reduce((sum, p) => sum + toNumber(p.unrealizedPnl), 0),
    [positionsForAccount],
  );

  const handleRefresh = useCallback(async () => {
    if (!accountId) return;
    setRefreshing(true);
    await Promise.all([fetchPositions(accountId), fetchOrders(accountId), refreshBalance()]);
    setRefreshing(false);
  }, [accountId, fetchPositions, fetchOrders, refreshBalance]);

  const handleOrderPress = useCallback(
    (order: Order) => {
      void cancelOrder(order.id);
    },
    [cancelOrder],
  );

  /** Quotes is the symbol list, and the order ticket opens from a symbol. */
  const openSymbolList = useCallback(() => {
    navigation.navigate('Quotes', { screen: 'QuotesList' });
  }, [navigation]);

  /** Funds is a screen in the More stack, one tab across. */
  const openFunds = useCallback(() => {
    navigation.navigate('More', { screen: 'Funds' });
  }, [navigation]);

  const renderRow: SectionListRenderItem<Row, Section> = useCallback(
    ({ item, section }: { item: Row; section: Section }) =>
      section.key === 'orders' ? (
        <PendingOrderRow
          order={item as Order}
          instrument={bySymbol[item.symbol]}
          onPress={handleOrderPress}
          pending={orderPendingIds.has(item.id)}
        />
      ) : (
        <PositionRow
          position={item as Position}
          instrument={bySymbol[item.symbol]}
          currency={currency}
          onPress={setSelected}
          pending={pendingIds.has(item.id)}
          stale={isStale}
        />
      ),
    [bySymbol, currency, handleOrderPress, isStale, orderPendingIds, pendingIds],
  );

  /**
   * A section only exists when it has rows.
   *
   * An "Orders (0)" band is a permanent reminder of something that is not
   * there; the list shows what the account HAS, and an entirely empty book
   * gets the empty state instead.
   */
  const sections = useMemo((): Section[] => {
    const out: Section[] = [];
    if (positionsForAccount.length > 0) {
      out.push({
        key: 'positions',
        title: 'Positions',
        note: formatSignedMoney(totalFloating, currency),
        tint:
          totalFloating > 0 ? colors.positive : totalFloating < 0 ? colors.down : colors.textSecondary,
        data: positionsForAccount,
      });
    }
    if (ordersForAccount.length > 0) {
      out.push({
        key: 'orders',
        title: 'Orders',
        note: `${ordersForAccount.length} · tap to cancel`,
        data: ordersForAccount,
      });
    }
    return out;
  }, [colors, currency, ordersForAccount, positionsForAccount, totalFloating]);

  const isEmpty = sections.length === 0;

  return (
    <Screen>
      <View style={[styles.header, { borderBottomColor: colors.border }]}>
        {/* The account replaces the screen title. "Trade" told the trader
            nothing they could not see from the tab bar; which account they are
            about to act on is the fact that matters here. */}
        <DrawerButton />
        <AccountSwitcher />
        <ConnectionPill compact />
        {/* Two actions, and only two: the thing this screen is for, and
            the thing that unblocks it. A book with no free margin cannot
            take an order, so "fund the account" belongs beside "trade"
            rather than four taps away in a menu.

            `marginLeft: auto` pins the pair to the right edge. Nothing to
            their left grows, so without it they sat wherever the account
            name happened to end — a different place on every account. */}
        <View style={styles.actions}>
          {/* Algorooms: the strategy engine, opened in the browser already
              signed in with this account. Absent where the site has no link. */}
          {algo.enabled && (
            <Pressable
              onPress={() => void algo.open().then((url) => (url ? Linking.openURL(url) : undefined))}
              disabled={algo.busy}
              hitSlop={8}
              android_ripple={{ color: colors.surfaceSunken, borderless: true }}
              accessibilityRole="button"
              accessibilityLabel="Open Algorooms for this account"
              style={[styles.algoPill, { borderColor: colors.accent, opacity: algo.busy ? 0.6 : 1 }]}
            >
              <Text style={[styles.algoLabel, { color: colors.accent }]}>Algo</Text>
            </Pressable>
          )}
          <Pressable
            onPress={openSymbolList}
            hitSlop={8}
            android_ripple={{ color: colors.surfaceSunken, borderless: true }}
            accessibilityRole="button"
            accessibilityLabel="New order — choose a symbol"
          >
            <TradeIcon color={colors.text} />
          </Pressable>
          <Pressable
            onPress={openFunds}
            hitSlop={8}
            android_ripple={{ color: colors.surfaceSunken, borderless: true }}
            accessibilityRole="button"
            accessibilityLabel="Add funds"
          >
            <FundsIcon color={colors.text} />
          </Pressable>
        </View>
      </View>

      <AccountSummary balance={balance} status={accountStatus} />

      {/* The honest message when the link is down: what is shown, and how
          old it is — never a zeroed book. */}
      {isStale ? (
        <Banner
          message={
            lastConfirmedAt > 0
              ? `Showing last confirmed positions from ${formatAge(lastConfirmedAt)}. Reconnecting…`
              : 'Reconnecting — showing the last data received.'
          }
        />
      ) : null}

      {isLoading ? (
        <LoadingView label="Loading your book" />
      ) : (
        <SectionList
          sections={sections}
          keyExtractor={(item) => item.id}
          renderItem={renderRow}
          renderSectionHeader={({ section: s }) => (
            <SectionBand title={s.title} note={s.note} tint={s.tint} />
          )}
          stickySectionHeadersEnabled
          initialNumToRender={10}
          windowSize={7}
          removeClippedSubviews
          ListEmptyComponent={
            <EmptyState
              title="No open positions"
              message="Place an order from Quotes or a chart to open one. Working orders appear here too, until they fill or are cancelled."
              actionLabel="Browse instruments"
              onAction={openSymbolList}
            />
          }
          contentContainerStyle={isEmpty ? styles.emptyList : undefined}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void handleRefresh()}
              tintColor={colors.accent}
              colors={[colors.accent]}
            />
          }
        />
      )}

      <PositionActionsSheet
        position={selected}
        instrument={selected ? bySymbol[selected.symbol] : undefined}
        currency={currency}
        visible={selected !== null}
        onClose={() => setSelected(null)}
        onClosePosition={async (id, quantity) => {
          await closePosition(id, quantity ? { quantity } : {});
        }}
        onModify={async (id, changes) => {
          await modifyPosition(id, changes);
        }}
        busy={selected ? pendingIds.has(selected.id) : false}
      />
    </Screen>
  );
};

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xl,
    marginLeft: 'auto',
  },
  algoPill: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  algoLabel: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.3,
  },

  emptyList: { flexGrow: 1 },
});
