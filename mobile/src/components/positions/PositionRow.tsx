import React, { memo, useCallback } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { EstimateTag } from '@/components/common/ConnectionPill';
import { DeskTag } from '@/components/common/DeskTag';
import { AppText } from '@/components/common/Text';
import { fontSize, radius, spacing } from '@/constants/theme';
import { ORDER_SIDE } from '@/constants/trading';
import { useLivePnl } from '@/hooks/useLivePnl';
import { useQuote } from '@/hooks/useQuote';
import { useTheme } from '@/hooks/useTheme';
import type { Instrument } from '@/types/market';
import type { Position } from '@/types/trading';
import { toNumber } from '@/utils/decimal';
import { formatPercent, formatPrice, formatSignedMoney } from '@/utils/format';

interface Props {
  position: Position;
  instrument: Instrument | undefined;
  currency: string;
  onPress: (position: Position) => void;
  /** True while a close or modify is in flight for this row. */
  pending?: boolean;
  /** Dims the row and hides the estimate tag when data is not live. */
  stale?: boolean;
}

/**
 * One open position, laid out the way a terminal lists it.
 *
 *     EURUSD, buy 0.01                            -0.49
 *     1.15388 → 1.15340
 *     S/L 1.15000   T/P 1.16000
 *
 * The side is coloured rather than the symbol, blue for buy and red for sell,
 * because on a book of ten rows the direction is what the eye is hunting for.
 * That blue is the app's `accent`, not a new colour, and it is deliberately
 * not the green/red up-down pair used for prices: there the colour means "the
 * market moved", here it means "I am long".
 *
 * The third line appears ONLY when a stop or a target is actually set. A row
 * of em-dashes on every unprotected position trains the eye to skip the line,
 * which is exactly the line that matters when one of them IS set.
 *
 * Reads its own quote, like `QuoteRow`, so a tick on BTCUSD re-renders the
 * BTCUSD position and nothing else. The P&L shown is the live estimate (see
 * `useLivePnl`), tagged EST when it has moved away from the server's last
 * authoritative figure — the trader can always tell which number the broker
 * is actually holding.
 */
export const PositionRow = memo(function PositionRow({
  position,
  instrument,
  currency,
  onPress,
  pending = false,
  stale = false,
}: Props) {
  const { colors } = useTheme();
  const quote = useQuote(position.symbol);
  const pnl = useLivePnl(position);

  const precision = instrument?.pricePrecision ?? 2;
  const quantityPrecision = instrument?.quantityPrecision ?? 2;
  const isBuy = position.side === ORDER_SIDE.BUY;

  const handlePress = useCallback(() => onPress(position), [onPress, position]);

  // When the link is down there is no live mark, so the server's figure is
  // the only honest one to show.
  const displayPnl = stale ? pnl.serverValue : pnl.value;
  const currentPrice = stale
    ? position.currentPrice
    : (quote?.[isBuy ? 'bid' : 'ask'] ?? quote?.last ?? position.currentPrice);

  const sideColour = isBuy ? colors.positive : colors.down;
  const pnlColour =
    displayPnl > 0 ? colors.positive : displayPnl < 0 ? colors.down : colors.textSecondary;

  const protectedBy = position.stopLoss || position.takeProfit;

  return (
    <Pressable
      onPress={handlePress}
      disabled={pending}
      android_ripple={{ color: colors.surfaceSunken }}
      style={({ pressed }) => [
        styles.row,
        { borderBottomColor: colors.border, opacity: pending ? 0.5 : pressed ? 0.8 : 1 },
      ]}
    >
      <View style={styles.line}>
        <AppText style={styles.title} weight="600" numberOfLines={1}>
          {position.symbol},{' '}
          <AppText style={[styles.title, { color: sideColour }]} weight="600">
            {isBuy ? 'buy' : 'sell'} {toNumber(position.quantity).toFixed(quantityPrecision)}
          </AppText>
        </AppText>

        {/* Said on the ROW, not in a detail screen. Which account holds a
            position changes what closing it does and whose money moves —
            that cannot be one tap away. */}
        {position.placedByDesk ? <DeskTag /> : null}
        {position.isBroker ? (
          <View style={[styles.brokerTag, { borderColor: colors.border }]}>
            <AppText style={styles.brokerTagText} tone="secondary" weight="700" uppercase>
              {position.broker ?? 'broker'}
            </AppText>
          </View>
        ) : null}

        <View style={styles.pnlLine}>
          {pnl.isEstimate && !stale ? <EstimateTag /> : null}
          <AppText style={[styles.pnl, { color: pnlColour }]} weight="600" numeric>
            {formatSignedMoney(displayPnl, currency)}
          </AppText>
        </View>
      </View>

      <View style={styles.line}>
        <AppText style={styles.sub} tone="secondary" numeric numberOfLines={1}>
          {formatPrice(position.entryPrice, precision)} → {formatPrice(currentPrice, precision)}
        </AppText>
        {/* The percent, not the margin. A bare margin figure here would be a
            number with no label; `%` labels itself, and margin is already
            spelled out in the sheet this row opens. */}
        <AppText style={[styles.meta, { color: pnlColour }]} numeric>
          {formatPercent(pnl.percent)}
        </AppText>
      </View>

      {protectedBy ? (
        <View style={styles.protection}>
          {position.stopLoss ? (
            <AppText style={styles.meta} tone="secondary" numeric>
              S/L {formatPrice(position.stopLoss, precision)}
            </AppText>
          ) : null}
          {position.takeProfit ? (
            <AppText style={styles.meta} tone="secondary" numeric>
              T/P {formatPrice(position.takeProfit, precision)}
            </AppText>
          ) : null}
        </View>
      ) : null}
    </Pressable>
  );
},
(prev, next) =>
  prev.position.id === next.position.id &&
  prev.position.quantity === next.position.quantity &&
  prev.position.stopLoss === next.position.stopLoss &&
  prev.position.takeProfit === next.position.takeProfit &&
  prev.position.unrealizedPnl === next.position.unrealizedPnl &&
  prev.position.currentPrice === next.position.currentPrice &&
  prev.pending === next.pending &&
  prev.stale === next.stale &&
  prev.currency === next.currency &&
  prev.instrument === next.instrument &&
  prev.onPress === next.onPress,
);

const styles = StyleSheet.create({
  brokerTag: {
    marginLeft: spacing.xs,
    paddingHorizontal: spacing.xs,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.pill,
  },
  brokerTagText: { fontSize: fontSize.micro, letterSpacing: 0.4 },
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
  title: { fontSize: fontSize.medium, flexShrink: 1 },
  sub: { fontSize: fontSize.small, flexShrink: 1 },
  meta: { fontSize: fontSize.tiny },
  pnlLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  pnl: { fontSize: fontSize.medium },
  protection: { flexDirection: 'row', gap: spacing.xl },
});
