import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp, NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useMemo } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';

import { Button, IconButton, SideButton } from '@/components/common/Button';
import { BackIcon } from '@/components/common/MenuIcons';
import { ConnectionPill } from '@/components/common/ConnectionPill';
import { LoadingView } from '@/components/common/Feedback';
import { Card, Divider, Header, Screen, SectionTitle, ValueRow } from '@/components/common/Screen';
import { AppText, PriceText } from '@/components/common/Text';
import { fontSize, spacing } from '@/constants/theme';
import { ORDER_SIDE, type OrderSide } from '@/constants/trading';
import { useFavourites, useIsFavourite } from '@/hooks/useFavourites';
import { useLiveQuote } from '@/hooks/useQuote';
import { useTheme } from '@/hooks/useTheme';
import type { QuotesStackParamList, RootStackParamList } from '@/navigation/types';
import { useInstrumentsStore } from '@/store/instrumentsStore';
import { usePositionsStore } from '@/store/positionsStore';
import { spread as computeSpread } from '@/utils/decimal';
import { EMPTY, formatAge, formatCompact, formatPercent, formatPrice, splitPrice } from '@/utils/format';
import { MARKET_STATUS_LABEL, resolveMarketStatus } from '@/utils/marketStatus';

type Props = NativeStackScreenProps<QuotesStackParamList, 'InstrumentDetail'>;
type RootNav = NativeStackNavigationProp<RootStackParamList>;

/**
 * Instrument detail (spec 4).
 *
 * Reads its quote through `useLiveQuote`, which holds the subscription for
 * as long as the screen is mounted and re-renders only this screen. The
 * price updates in place — no list re-render, no flicker, no layout shift,
 * because every numeric field is tabular and fixed-width.
 */
export const InstrumentDetailScreen = ({ route, navigation }: Props): React.JSX.Element => {
  const { colors } = useTheme();
  const rootNavigation = useNavigation<RootNav>();
  const { symbol } = route.params;

  const instrument = useInstrumentsStore((s) => s.bySymbol[symbol.toUpperCase()]);
  const loadInstrument = useInstrumentsStore((s) => s.loadInstrument);
  const quote = useLiveQuote(symbol);

  // The ☆ writes the server's Favorites — the Quotes tab's list.
  const isFavourite = useIsFavourite(symbol);
  const { toggle: toggleFavourite } = useFavourites();

  // useShallow is LOAD-BEARING, not a tidy-up.
  //
  // This filters, so it builds a new array on every call. zustand v5 feeds the
  // result to useSyncExternalStore, which compares snapshots by identity — a
  // fresh array each render means "the store changed", React re-renders, the
  // selector builds another fresh array, and the screen dies with "Maximum
  // update depth exceeded" the moment an instrument is opened.
  //
  // useShallow compares element by element and hands back the PREVIOUS array
  // when nothing moved, so an unchanged position list is the same snapshot.
  const upper = symbol.toUpperCase();
  const openPositions = usePositionsStore(
    useShallow((s) => s.positions.filter((p) => p.symbol === upper)),
  );

  useEffect(() => {
    if (!instrument) void loadInstrument(symbol);
  }, [instrument, loadInstrument, symbol]);

  const openTicket = useCallback(
    (side?: OrderSide) => {
      rootNavigation.navigate('OrderTicket', { symbol: symbol.toUpperCase(), ...(side ? { side } : {}) });
    },
    [rootNavigation, symbol],
  );

  const openChart = useCallback(() => {
    // `Main` is the DRAWER; the tabs live inside it under `Tabs`. Naming the
    // tab directly targets a drawer route that does not exist, which is why
    // this did nothing once the drawer was added.
    rootNavigation.navigate('Main', {
      screen: 'Tabs',
      params: {
        screen: 'Charts',
        params: { screen: 'ChartView', params: { symbol: symbol.toUpperCase() } },
      },
    } as never);
  }, [rootNavigation, symbol]);

  const precision = instrument?.pricePrecision ?? 2;

  const bidParts = useMemo(() => splitPrice(quote?.bid, precision), [quote?.bid, precision]);
  const askParts = useMemo(() => splitPrice(quote?.ask, precision), [quote?.ask, precision]);

  const spreadValue = useMemo(
    () => computeSpread(quote?.bid ?? null, quote?.ask ?? null, precision),
    [quote?.bid, quote?.ask, precision],
  );

  if (!instrument) {
    return (
      <Screen>
        <Header title={symbol} />
        <LoadingView label="Loading instrument" />
      </Screen>
    );
  }

  const marketStatus = resolveMarketStatus(instrument, quote);
  const isOpen = marketStatus === 'open';
  const change = quote?.changePercent ?? null;
  const changeTone = change === null ? 'tertiary' : change > 0 ? 'up' : change < 0 ? 'down' : 'tertiary';

  return (
    <Screen edges={['top', 'bottom']}>
      <Header
        title={instrument.symbol}
        subtitle={instrument.name}
        left={
          <IconButton onPress={navigation.goBack} accessibilityLabel="Back">
            <BackIcon />
          </IconButton>
        }
        right={
          <IconButton
            onPress={() => void toggleFavourite(instrument.symbol)}
            accessibilityLabel={isFavourite ? 'Remove from favourites' : 'Add to favourites'}
          >
            <AppText variant="heading" tone={isFavourite ? 'accent' : 'tertiary'}>
              {isFavourite ? '★' : '☆'}
            </AppText>
          </IconButton>
        }
      />

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        {/* The book */}
        <View style={[styles.bookRow, { backgroundColor: colors.surfaceAlt }]}>
          <View style={styles.bookCell}>
            <AppText variant="micro" tone="tertiary" uppercase>
              Bid
            </AppText>
            {bidParts ? (
              <PriceText {...bidParts} color={colors.up} size={fontSize.xl} />
            ) : (
              <AppText variant="title" tone="tertiary" numeric>
                {EMPTY}
              </AppText>
            )}
          </View>

          <View style={styles.spreadCell}>
            <AppText variant="micro" tone="tertiary" uppercase>
              Spread
            </AppText>
            <AppText variant="label" tone="secondary" numeric weight="600">
              {spreadValue ? spreadValue.points.toFixed(1) : EMPTY}
            </AppText>
          </View>

          <View style={[styles.bookCell, styles.bookCellRight]}>
            <AppText variant="micro" tone="tertiary" uppercase>
              Ask
            </AppText>
            {askParts ? (
              <PriceText {...askParts} color={colors.down} size={fontSize.xl} />
            ) : (
              <AppText variant="title" tone="tertiary" numeric>
                {EMPTY}
              </AppText>
            )}
          </View>
        </View>

        {/* Session status — and how fresh this is */}
        <View style={styles.statusRow}>
          <View style={styles.statusLeft}>
            <View
              style={[
                styles.statusDot,
                { backgroundColor: isOpen ? colors.up : colors.warning },
              ]}
            />
            <AppText variant="caption" tone={isOpen ? 'secondary' : 'warning'} weight="600">
              {MARKET_STATUS_LABEL[marketStatus]}
            </AppText>
          </View>
          <AppText variant="caption" tone={changeTone} numeric weight="600">
            {formatPercent(change)}
          </AppText>
        </View>

        <SectionTitle>Session</SectionTitle>

        <Card padded={false} style={styles.card}>
          <View style={styles.cardInner}>
            <ValueRow label="Day high" value={formatPrice(quote?.dayHigh, precision)} dense />
            <ValueRow label="Day low" value={formatPrice(quote?.dayLow, precision)} dense />
            <ValueRow label="Open" value={formatPrice(quote?.open, precision)} dense />
            <ValueRow
              label="Previous close"
              value={formatPrice(quote?.previousClose, precision)}
              dense
            />
            <ValueRow label="Volume" value={formatCompact(quote?.volume)} dense />
            <Divider />
            <ValueRow
              label="Last update"
              value={quote?.ts ? formatAge(quote.ts) : EMPTY}
              dense
              valueTone={isOpen ? 'default' : 'warning'}
            />
          </View>
        </Card>

        <SectionTitle>Contract</SectionTitle>

        <Card padded={false} style={styles.card}>
          <View style={styles.cardInner}>
            <ValueRow label="Minimum volume" value={instrument.minOrderSize} dense />
            <ValueRow label="Maximum volume" value={instrument.maxOrderSize} dense />
            <ValueRow label="Volume step" value={instrument.lotSize} dense />
            <ValueRow label="Tick size" value={instrument.tickSize} dense />
            <ValueRow label="Quote currency" value={instrument.quoteCurrency} dense />
            {instrument.exchange ? (
              <ValueRow label="Exchange" value={instrument.exchange} dense />
            ) : null}
          </View>
        </Card>

        {openPositions.length > 0 ? (
          <>
            <SectionTitle>Your exposure</SectionTitle>
            <Card style={styles.card}>
              {openPositions.map((position) => (
                <ValueRow
                  key={position.id}
                  label={`${position.side === ORDER_SIDE.BUY ? 'Buy' : 'Sell'} ${position.quantity}`}
                  value={`Entry ${formatPrice(position.entryPrice, precision)}`}
                  dense
                />
              ))}
            </Card>
          </>
        ) : null}

        <View style={styles.secondaryActions}>
          <Button label="Open chart" onPress={openChart} variant="secondary" style={styles.flex} />
          <Button label="New order" onPress={() => openTicket()} variant="secondary" style={styles.flex} />
        </View>

        <View style={styles.footerNote}>
          <ConnectionPill />
        </View>
      </ScrollView>

      {/* Buy and sell stay pinned, exactly where they are on every other
          trading surface in the app. */}
      <View style={[styles.actions, { borderTopColor: colors.border, backgroundColor: colors.surface }]}>
        {/* Straight to the ticket, where the size is set. The ticket
            places on a tap, so this is one press away from an order. */}
        <SideButton
          side={ORDER_SIDE.SELL}
          price={formatPrice(quote?.bid, precision)}
          caption="Bid"
          onPress={() => openTicket(ORDER_SIDE.SELL)}
          disabled={!isOpen}
        />
        <SideButton
          side={ORDER_SIDE.BUY}
          price={formatPrice(quote?.ask, precision)}
          caption="Ask"
          onPress={() => openTicket(ORDER_SIDE.BUY)}
          disabled={!isOpen}
        />
      </View>
    </Screen>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { paddingBottom: spacing.xxl },
  bookRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: spacing.xl,
    paddingHorizontal: spacing.lg,
  },
  bookCell: { flex: 1, gap: 2 },
  bookCellRight: { alignItems: 'flex-end' },
  spreadCell: { alignItems: 'center', gap: 2, paddingHorizontal: spacing.lg },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  statusLeft: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  statusDot: { width: 6, height: 6, borderRadius: 3 },
  card: { marginHorizontal: spacing.lg },
  cardInner: { paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  secondaryActions: {
    flexDirection: 'row',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.xl,
  },
  footerNote: { alignItems: 'center', paddingTop: spacing.xl },
  actions: {
    flexDirection: 'row',
    gap: spacing.md,
    padding: spacing.lg,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
