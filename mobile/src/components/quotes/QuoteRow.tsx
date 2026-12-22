import React, { memo, useMemo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, { interpolateColor, useAnimatedStyle } from 'react-native-reanimated';

import { AppText, PriceText } from '@/components/common/Text';
import { fontSize, spacing } from '@/constants/theme';
import { usePriceFlash } from '@/hooks/usePriceFlash';
import { useQuote } from '@/hooks/useQuote';
import { useTheme } from '@/hooks/useTheme';
import type { Instrument } from '@/types/market';
import { spread as computeSpread } from '@/utils/decimal';
import { EMPTY, formatClock, formatPercent, splitPrice } from '@/utils/format';
import { MARKET_STATUS_SHORT, resolveMarketStatus } from '@/utils/marketStatus';

interface Props {
  instrument: Instrument;
  onPress: (symbol: string) => void;
  onLongPress?: (symbol: string) => void;
  isFavourite?: boolean;
}

/**
 * Fixed, so FlatList can skip measuring every row — which is what keeps the
 * list smooth while prices tick underneath. Raised from 74 when the row grew a
 * third line on the left and the prices went up to 20pt.
 */
export const QUOTE_ROW_HEIGHT = 80;

/**
 * One instrument in the watchlist.
 *
 * ── WHY THIS COMPONENT IS SHAPED THIS WAY (spec 3, 19) ────────────────
 * It takes the INSTRUMENT as a prop and reads the QUOTE from a hook.
 *
 * That separation is the entire performance story. The instrument is
 * stable reference data, so `memo` blocks re-renders from the parent list.
 * The quote comes from `useQuote`, which subscribes to this symbol alone —
 * so when EURUSD ticks, exactly one of these components re-renders, and
 * the FlatList, the screen and the other 199 rows do nothing.
 *
 * The alternative — passing quotes down as props — would re-render the
 * entire list on every tick, which at a few hundred ticks a second is the
 * whole frame budget spent on rows nobody is looking at.
 * ──────────────────────────────────────────────────────────────────────
 */
export const QuoteRow = memo(function QuoteRow({
  instrument,
  onPress,
  onLongPress,
  isFavourite = false,
}: Props) {
  const { colors } = useTheme();
  const quote = useQuote(instrument.symbol);

  const marketStatus = resolveMarketStatus(instrument, quote);
  const isOpen = marketStatus === 'open';

  // Flash is driven on the UI thread — no JS work per tick.
  const flash = usePriceFlash(quote?.last ?? null, quote?.direction ?? 'flat', isOpen);

  const flashStyle = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(
      flash.progress.value,
      [0, 1],
      ['transparent', flash.direction.value > 0 ? colors.upSoft : colors.downSoft],
    ),
  }));

  const precision = instrument.pricePrecision;

  const bidParts = useMemo(() => splitPrice(quote?.bid, precision), [quote?.bid, precision]);
  const askParts = useMemo(() => splitPrice(quote?.ask, precision), [quote?.ask, precision]);

  const spreadValue = useMemo(
    () => computeSpread(quote?.bid ?? null, quote?.ask ?? null, precision),
    [quote?.bid, quote?.ask, precision],
  );

  const change = quote?.changePercent ?? null;
  const changeTone = change === null ? 'tertiary' : change > 0 ? 'up' : change < 0 ? 'down' : 'tertiary';

  /**
   * The day's move in POINTS — the unit a terminal quotes it in.
   *
   * A percentage alone does not tell a scalper anything: 0.16% on AUDCAD and
   * 0.16% on AUDJPY are different numbers of pips, and pips are what a stop is
   * set in. Derived from the absolute change and the instrument's own
   * precision, so it is right for a 5-digit pair and a 2-digit index alike.
   */
  const points = useMemo(() => {
    const abs = quote?.change;
    if (abs === null || abs === undefined || abs === '') return null;
    const n = Number(abs);
    if (!Number.isFinite(n)) return null;
    return Math.round(n * 10 ** precision);
  }, [quote?.change, precision]);

  return (
    <Pressable
      onPress={() => onPress(instrument.symbol)}
      onLongPress={onLongPress ? () => onLongPress(instrument.symbol) : undefined}
      android_ripple={{ color: colors.surfaceSunken }}
    >
      <Animated.View
        style={[styles.row, { borderBottomColor: colors.border, height: QUOTE_ROW_HEIGHT }, flashStyle]}
      >
{/* Left: the day's move, the symbol, and when it last ticked.
            The instrument's NAME is deliberately not here — it is the same on
            every row of a pair family (three "Australian Dollar vs …" in a
            row) and it pushed the symbol, which is what a trader actually
            scans for, down to a caption. It is one tap away on the detail
            screen. */}
        <View style={styles.left}>
          <View style={styles.changeLine}>
            {points !== null ? (
              <AppText style={styles.changePoints} tone={changeTone} numeric weight="500">
                {points > 0 ? '+' : ''}{points}
              </AppText>
            ) : null}
            <AppText style={styles.changePct} tone={changeTone} numeric weight="500">
              {formatPercent(change)}
            </AppText>
          </View>

          <View style={styles.symbolLine}>
            <AppText style={styles.symbol} weight="500" numberOfLines={1}>
              {instrument.symbol}
            </AppText>
            {isFavourite ? (
              <View style={[styles.favouriteDot, { backgroundColor: colors.accent }]} />
            ) : null}
          </View>

          <View style={styles.metaLine}>
            <AppText
              style={styles.meta}
              tone={isOpen ? 'tertiary' : 'warning'}
              numeric
              weight={isOpen ? '400' : '600'}
            >
              {isOpen ? formatClock(quote?.ts ?? null) : MARKET_STATUS_SHORT[marketStatus]}
            </AppText>
            {spreadValue ? (
              <>
                {/* The spread, marked the way a terminal marks it. */}
                <AppText style={styles.meta} tone="tertiary">
                  ⊢
                </AppText>
                <AppText style={styles.meta} tone="tertiary" numeric>
                  {Math.round(spreadValue.points)}
                </AppText>
              </>
            ) : null}
          </View>
        </View>

        {/* Right: bid left of ask, as on a dealing screen, with the day's
            range under them. */}
        <View style={styles.right}>
          <View style={styles.priceLine}>
            {bidParts ? (
              <PriceText {...bidParts} color={colors.textSecondary} size={18} />
            ) : (
              <AppText style={styles.priceEmpty} tone="tertiary" numeric>
                {EMPTY}
              </AppText>
            )}
            {askParts ? (
              <PriceText {...askParts} color={colors.down} size={18} />
            ) : (
              <AppText style={styles.priceEmpty} tone="tertiary" numeric>
                {EMPTY}
              </AppText>
            )}
          </View>

          <View style={styles.statsLine}>
            <AppText style={styles.meta} tone="tertiary" numeric>
              L: {quote?.dayLow ? Number(quote.dayLow).toFixed(precision) : EMPTY}
            </AppText>
            <AppText style={styles.meta} tone="tertiary" numeric>
              H: {quote?.dayHigh ? Number(quote.dayHigh).toFixed(precision) : EMPTY}
            </AppText>
          </View>
        </View>
      </Animated.View>
    </Pressable>
  );
},
// The instrument is reference data; only an actual change to it (or to
// favourite state) should re-render. Quote changes arrive via the hook.
(prev, next) =>
  prev.instrument.symbol === next.instrument.symbol &&
  prev.instrument.tradingEnabled === next.instrument.tradingEnabled &&
  prev.instrument.pricePrecision === next.instrument.pricePrecision &&
  prev.isFavourite === next.isFavourite &&
  prev.onPress === next.onPress &&
  prev.onLongPress === next.onLongPress,
);

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: spacing.lg,
  },
  left: { flex: 1, gap: 1 },
  changeLine: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.xs },
  changePoints: { fontSize: fontSize.small },
  changePct: { fontSize: fontSize.small },
  // Still the largest thing on its side of the row — it is what a trader
  // scans a list of forty rows for — just not as loud as it was at 20pt.
  symbol: { fontSize: 18 },
  symbolLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  favouriteDot: { width: 5, height: 5, borderRadius: 3 },
  metaLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  meta: { fontSize: fontSize.tiny },
  right: { alignItems: 'flex-end', gap: spacing.xs },
  priceLine: { flexDirection: 'row', alignItems: 'flex-end', gap: spacing.md },
  priceEmpty: { fontSize: 18 },
  statsLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
});
