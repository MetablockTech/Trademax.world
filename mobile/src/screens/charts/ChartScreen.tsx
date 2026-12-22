import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { AlertSheet } from '@/components/alerts/AlertSheet';
import { ChartControls, CrosshairBar, TimeframeBar, type ChartType } from '@/components/chart/ChartToolbar';
import { IndicatorSheet } from '@/components/chart/IndicatorSheet';
import { TradingChart, type CrosshairData, type TradingChartHandle } from '@/components/chart/TradingChart';
import { ConnectionPill } from '@/components/common/ConnectionPill';
import { EmptyState } from '@/components/common/Feedback';
import { DrawerButton } from '@/components/common/DrawerButton';
import { AlertIcon } from '@/components/common/MenuIcons';
import { Screen } from '@/components/common/Screen';
import { AppText } from '@/components/common/Text';
import { BottomTradePanel } from '@/components/trade/BottomTradePanel';
import type { IndicatorInstance } from '@/charts/indicators';
import { spacing } from '@/constants/theme';
import type { TimeframeId } from '@/constants/timeframes';
import type { OrderSide } from '@/constants/trading';
import { useQuote } from '@/hooks/useQuote';
import { useTheme } from '@/hooks/useTheme';
import type { RootStackParamList } from '@/navigation/types';
import { useInstrumentsStore } from '@/store/instrumentsStore';
import { useSettingsStore } from '@/store/settingsStore';
import { toNumber } from '@/utils/decimal';
import { formatPercent, formatPrice } from '@/utils/format';

type Nav = NativeStackNavigationProp<RootStackParamList>;

interface Props {
  /** Symbol to chart. Falls back to the first watchlist entry. */
  symbol?: string;
}

/**
 * The chart tab.
 *
 * Layout order is deliberate and matches how a trader works: chart takes
 * every pixel it can, the toolbar sits above it, and the order panel is
 * pinned to the bottom edge with no gap between them (spec 18).
 */
export const ChartScreen = ({ symbol: symbolProp }: Props): React.JSX.Element => {
  const { colors } = useTheme();
  const navigation = useNavigation<Nav>();
  const chartRef = useRef<TradingChartHandle>(null);

  const symbols = useInstrumentsStore((s) => s.symbols);
  const bySymbol = useInstrumentsStore((s) => s.bySymbol);
  const loadInstrument = useInstrumentsStore((s) => s.loadInstrument);

  const defaultTimeframe = useSettingsStore((s) => s.defaultTimeframe);
  const setDefaultTimeframe = useSettingsStore((s) => s.setDefaultTimeframe);
  const defaultVolume = useSettingsStore((s) => s.defaultVolume);

  const activeSymbol = symbolProp ?? symbols[0];
  const instrument = activeSymbol ? bySymbol[activeSymbol] : undefined;
  const quote = useQuote(activeSymbol ?? '');

  const [timeframe, setTimeframe] = useState<TimeframeId>(defaultTimeframe);
  const [chartType, setChartType] = useState<ChartType>('candlestick');
  const [showVolume, setShowVolume] = useState(true);
  const [indicators, setIndicators] = useState<IndicatorInstance[]>([]);
  const [indicatorSheet, setIndicatorSheet] = useState(false);
  const [crosshair, setCrosshair] = useState<CrosshairData | null>(null);
  /** The alert sheet, open at a price (null = the live price), or closed. */
  const [alertAt, setAlertAt] = useState<{ price: number | null } | null>(null);
  const crosshairHold = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [following, setFollowing] = useState(true);
  const [loading, setLoading] = useState(false);
  const [volume, setVolume] = useState(defaultVolume);
  const [stopLoss] = useState('');
  const [takeProfit] = useState('');

  useEffect(() => {
    if (activeSymbol && !instrument) void loadInstrument(activeSymbol);
  }, [activeSymbol, instrument, loadInstrument]);

  // The crosshair bar lingers a moment after the finger lifts, so its
  // "Alert" chip — the price the trader was pointing at — can still be tapped.
  const handleCrosshair = useCallback((data: CrosshairData | null) => {
    if (crosshairHold.current) {
      clearTimeout(crosshairHold.current);
      crosshairHold.current = null;
    }
    if (data) {
      setCrosshair(data);
      return;
    }
    crosshairHold.current = setTimeout(() => setCrosshair(null), 3000);
  }, []);
  useEffect(() => () => {
    if (crosshairHold.current) clearTimeout(crosshairHold.current);
  }, []);

  const handleTimeframe = useCallback(
    (next: TimeframeId) => {
      setTimeframe(next);
      // Remembered, so the trader's preferred resolution survives a restart.
      setDefaultTimeframe(next);
    },
    [setDefaultTimeframe],
  );

  const handleTrade = useCallback(
    (side: OrderSide) => {
      if (!instrument) return;
      navigation.navigate('OrderTicket', { symbol: instrument.symbol, side, volume });
    },
    [navigation, instrument, volume],
  );

  const openTicketForLevels = useCallback(() => {
    if (!instrument) return;
    navigation.navigate('OrderTicket', { symbol: instrument.symbol });
  }, [navigation, instrument]);

  const activeIndicatorCount = useMemo(
    () => indicators.filter((i) => i.enabled).length,
    [indicators],
  );

  const candle = crosshair?.candle as
    | { open: number; high: number; low: number; close: number }
    | null
    | undefined;

  if (!instrument) {
    return (
      <Screen>
        <EmptyState
          title="No instrument selected"
          message="Pick an instrument from Quotes to chart it."
        />
      </Screen>
    );
  }

  const change = quote?.changePercent ?? null;
  const changeTone = change === null ? 'tertiary' : change > 0 ? 'up' : change < 0 ? 'down' : 'tertiary';

  return (
    <Screen>
      {/* Header: identity and the one price that matters */}
      <Pressable
        style={[styles.header, { borderBottomColor: colors.border }]}
        onPress={() => navigation.navigate('Main', { screen: 'Tabs', params: { screen: 'Quotes' } } as never)}
      >
        {/* Inside the header row but before its text: the header itself is a
            Pressable that jumps to Quotes, and a button nested in a Pressable
            still receives its own press first, so the menu wins the tap it is
            over and the rest of the bar keeps its behaviour. */}
        <DrawerButton />
        <View style={styles.headerLeft}>
          <AppText variant="heading" weight="700">
            {instrument.symbol}
          </AppText>
          <AppText variant="micro" tone="tertiary" numberOfLines={1}>
            {instrument.name}
          </AppText>
        </View>

        <View style={styles.headerRight}>
          <AppText variant="heading" numeric weight="600">
            {formatPrice(quote?.last ?? quote?.bid, instrument.pricePrecision)}
          </AppText>
          <AppText variant="micro" tone={changeTone} numeric weight="600">
            {formatPercent(change)}
          </AppText>
        </View>

        {/* Create an alert at the live price — a press here wins over the
            header's own press, like the menu button. */}
        <Pressable
          onPress={() => setAlertAt({ price: null })}
          hitSlop={8}
          android_ripple={{ color: colors.surfaceSunken, borderless: true }}
          accessibilityRole="button"
          accessibilityLabel="Create an alert"
        >
          <AlertIcon color={colors.text} />
        </Pressable>

        <ConnectionPill compact />
      </Pressable>

      <TimeframeBar value={timeframe} onChange={handleTimeframe} />

      <ChartControls
        chartType={chartType}
        onChartType={setChartType}
        showVolume={showVolume}
        onToggleVolume={() => setShowVolume((v) => !v)}
        indicatorCount={activeIndicatorCount}
        onOpenIndicators={() => setIndicatorSheet(true)}
        following={following}
        onScrollToRealtime={() => chartRef.current?.scrollToRealtime()}
      />

      {crosshair ? (
        <CrosshairBar
          time={crosshair.time}
          open={candle?.open ?? null}
          high={candle?.high ?? null}
          low={candle?.low ?? null}
          close={candle?.close ?? null}
          precision={instrument.pricePrecision}
          price={typeof crosshair.price === 'number' ? crosshair.price : null}
          onAlert={() => setAlertAt({ price: typeof crosshair.price === 'number' ? crosshair.price : null })}
        />
      ) : null}

      <View style={styles.chart}>
        <TradingChart
          ref={chartRef}
          instrument={instrument}
          timeframe={timeframe}
          chartType={chartType}
          showVolume={showVolume}
          indicators={indicators}
          onCrosshair={handleCrosshair}
          onFollowingChange={setFollowing}
          onLoadingChange={setLoading}
        />

        {loading ? (
          <View style={[styles.loadingOverlay, { backgroundColor: colors.surface + 'CC' }]}>
            <ActivityIndicator color={colors.accent} />
          </View>
        ) : null}
      </View>

      <BottomTradePanel
        instrument={instrument}
        volume={volume}
        onVolumeChange={setVolume}
        stopLoss={stopLoss}
        takeProfit={takeProfit}
        onEditLevels={openTicketForLevels}
        onOpenTicket={handleTrade}
      />

      <AlertSheet
        visible={alertAt !== null}
        onClose={() => setAlertAt(null)}
        symbol={instrument.symbol}
        price={alertAt?.price ?? toNumber(quote?.last ?? quote?.bid ?? null)}
        interval={timeframe}
        precision={instrument.pricePrecision}
      />

      <IndicatorSheet
        visible={indicatorSheet}
        onClose={() => setIndicatorSheet(false)}
        indicators={indicators}
        onChange={setIndicators}
      />
    </Screen>
  );
};

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.lg,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerLeft: { flex: 1, gap: 1 },
  headerRight: { alignItems: 'flex-end', gap: 1 },
  chart: { flex: 1 },
  loadingOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
