import React, { memo, useCallback } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { DeskTag } from '@/components/common/DeskTag';
import { AppText } from '@/components/common/Text';
import { fontSize, spacing } from '@/constants/theme';
import { ORDER_SIDE, type OrderStatus } from '@/constants/trading';
import { useQuote } from '@/hooks/useQuote';
import { useTheme } from '@/hooks/useTheme';
import type { Instrument } from '@/types/market';
import type { Order } from '@/types/trading';
import { toNumber, toNumberOrNull } from '@/utils/decimal';
import { formatPrice } from '@/utils/format';

interface Props {
  order: Order;
  instrument: Instrument | undefined;
  onPress: (order: Order) => void;
  pending?: boolean;
}

const STATUS_LABEL: Partial<Record<OrderStatus, string>> = {
  PENDING: 'placed',
  OPEN: 'working',
  PARTIALLY_FILLED: 'part filled',
};

/**
 * A working order, laid out the way a terminal lists it.
 *
 *     EURUSD, buy limit 0.01                     placed
 *     1.15000                          0.00140 away
 *
 * The order TYPE rides in the title beside the side, as one phrase — "buy
 * limit" is a single idea, and splitting it into a coloured word and a grey
 * tag made two.
 *
 * The distance to the trigger is kept even though a terminal does not print
 * it: on a phone, "0.0014 away" is what tells a trader whether this order is
 * about to fire, and reading that off two numbers is arithmetic they should
 * not have to do.
 */
export const PendingOrderRow = memo(function PendingOrderRow({
  order,
  instrument,
  onPress,
  pending = false,
}: Props) {
  const { colors } = useTheme();
  const quote = useQuote(order.symbol);

  const precision = instrument?.pricePrecision ?? 2;
  const isBuy = order.side === ORDER_SIDE.BUY;

  // A buy order is measured against the ask it would lift.
  const market = toNumberOrNull(isBuy ? (quote?.ask ?? quote?.last) : (quote?.bid ?? quote?.last));
  const target = toNumberOrNull(order.price ?? order.stopPrice);
  const distance = market !== null && target !== null ? target - market : null;

  const handlePress = useCallback(() => onPress(order), [onPress, order]);

  const filled = toNumber(order.filledQuantity);
  const isPartial = filled > 0;
  const sideColour = isBuy ? colors.positive : colors.down;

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
          {order.symbol},{' '}
          <AppText style={[styles.title, { color: sideColour }]} weight="600">
            {isBuy ? 'buy' : 'sell'} {String(order.type).toLowerCase()} {order.quantity}
          </AppText>
        </AppText>
        {order.placedByDesk ? <DeskTag /> : null}

        <AppText
          style={[styles.status, { color: isPartial ? colors.warning : colors.textSecondary }]}
          weight="600"
        >
          {STATUS_LABEL[order.status] ?? String(order.status).toLowerCase()}
        </AppText>
      </View>

      <View style={styles.line}>
        <AppText style={styles.sub} tone="secondary" numeric numberOfLines={1}>
          {formatPrice(order.price ?? order.stopPrice, precision)}
        </AppText>
        {distance !== null ? (
          <AppText style={styles.meta} tone="tertiary" numeric>
            {distance > 0 ? '+' : ''}
            {distance.toFixed(precision)} away
          </AppText>
        ) : null}
      </View>

      {/* Only when there is something beyond the headline to say. A row of
          em-dashes on every plain order teaches the eye to skip this line. */}
      {order.stopLoss || order.takeProfit || isPartial ? (
        <View style={styles.meta2}>
          {order.stopLoss ? (
            <AppText style={styles.meta} tone="secondary" numeric>
              S/L {formatPrice(order.stopLoss, precision)}
            </AppText>
          ) : null}
          {order.takeProfit ? (
            <AppText style={styles.meta} tone="secondary" numeric>
              T/P {formatPrice(order.takeProfit, precision)}
            </AppText>
          ) : null}
          {isPartial ? (
            <AppText style={styles.meta} tone="warning" numeric>
              {order.filledQuantity} / {order.quantity} filled
            </AppText>
          ) : null}
        </View>
      ) : null}
    </Pressable>
  );
},
(prev, next) =>
  prev.order.id === next.order.id &&
  prev.order.status === next.order.status &&
  prev.order.price === next.order.price &&
  prev.order.stopPrice === next.order.stopPrice &&
  prev.order.quantity === next.order.quantity &&
  prev.order.filledQuantity === next.order.filledQuantity &&
  prev.order.stopLoss === next.order.stopLoss &&
  prev.order.takeProfit === next.order.takeProfit &&
  prev.pending === next.pending &&
  prev.instrument === next.instrument &&
  prev.onPress === next.onPress,
);

const styles = StyleSheet.create({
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
  meta2: { flexDirection: 'row', gap: spacing.xl },
  status: { fontSize: fontSize.tiny, letterSpacing: 0.3 },
});
