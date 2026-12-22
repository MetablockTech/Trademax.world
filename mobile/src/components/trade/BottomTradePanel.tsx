import React, { memo, useCallback } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { SideButton } from '@/components/common/Button';
import { AppText } from '@/components/common/Text';
import { radius, spacing } from '@/constants/theme';
import { ORDER_SIDE, type OrderSide } from '@/constants/trading';
import { useQuote } from '@/hooks/useQuote';
import { useTheme } from '@/hooks/useTheme';
import type { Instrument } from '@/types/market';
import { toNumber } from '@/utils/decimal';
import { formatPrice } from '@/utils/format';
import { canTrade, resolveMarketStatus } from '@/utils/marketStatus';

interface Props {
  instrument: Instrument;
  volume: string;
  onVolumeChange: (volume: string) => void;
  stopLoss: string;
  takeProfit: string;
  onEditLevels: () => void;
  /**
   * BUY / SELL open the order ticket — the one a tap on an instrument opens —
   * with that side and this volume filled in. Nothing is placed from here:
   * a one-tap market order off the chart sent real orders on a stray touch.
   */
  onOpenTicket: (side: OrderSide) => void;
}

/**
 * The compact order panel under the chart (spec 18).
 *
 * Kept to two rows on purpose. Every millimetre this panel takes is a
 * millimetre of chart the trader loses, so the volume stepper, both sides
 * and the protective levels are packed into roughly 100pt — no card
 * padding, no section gaps, no decorative spacing between the chart and
 * the controls.
 */
export const BottomTradePanel = memo(function BottomTradePanel({
  instrument,
  volume,
  onVolumeChange,
  stopLoss,
  takeProfit,
  onEditLevels,
  onOpenTicket,
}: Props) {
  const { colors } = useTheme();
  const quote = useQuote(instrument.symbol);

  const status = resolveMarketStatus(instrument, quote);
  const tradable = canTrade(status) && instrument.tradingEnabled;
  const precision = instrument.pricePrecision;

  const nudge = useCallback(
    (direction: 1 | -1) => {
      const step = toNumber(instrument.lotSize, 0.01);
      const places = instrument.lotSize.includes('.')
        ? instrument.lotSize.split('.')[1]?.length ?? 2
        : 0;
      const next = Math.max(toNumber(instrument.minOrderSize), toNumber(volume) + direction * step);
      onVolumeChange(next.toFixed(places));
    },
    [instrument.lotSize, instrument.minOrderSize, volume, onVolumeChange],
  );

  return (
    <View style={[styles.panel, { borderTopColor: colors.border, backgroundColor: colors.surface }]}>
      <View style={styles.mainRow}>
        <SideButton
          side={ORDER_SIDE.SELL}
          price={formatPrice(quote?.bid, precision)}
          caption="Bid"
          onPress={() => onOpenTicket(ORDER_SIDE.SELL)}
          disabled={!tradable}
          compact
        />

        {/* Volume sits between the two sides, where a thumb can reach it
            without covering either price. */}
        <View style={[styles.volume, { borderColor: colors.border }]}>
          <Pressable onPress={() => nudge(-1)} hitSlop={6} style={styles.volumeStep}>
            <AppText variant="heading" tone="secondary">
              −
            </AppText>
          </Pressable>
          <View style={styles.volumeValue}>
            <AppText variant="label" numeric weight="700">
              {volume}
            </AppText>
            <AppText variant="micro" tone="tertiary" uppercase>
              Volume
            </AppText>
          </View>
          <Pressable onPress={() => nudge(1)} hitSlop={6} style={styles.volumeStep}>
            <AppText variant="heading" tone="secondary">
              +
            </AppText>
          </Pressable>
        </View>

        <SideButton
          side={ORDER_SIDE.BUY}
          price={formatPrice(quote?.ask, precision)}
          caption="Ask"
          onPress={() => onOpenTicket(ORDER_SIDE.BUY)}
          disabled={!tradable}
          compact
        />
      </View>

      <Pressable onPress={onEditLevels} style={styles.levelsRow}>
        <View style={styles.level}>
          <AppText variant="micro" tone="tertiary" uppercase>
            SL
          </AppText>
          <AppText variant="caption" tone={stopLoss ? 'default' : 'tertiary'} numeric>
            {stopLoss || 'Not set'}
          </AppText>
        </View>

        <View style={[styles.levelDivider, { backgroundColor: colors.border }]} />

        <View style={styles.level}>
          <AppText variant="micro" tone="tertiary" uppercase>
            TP
          </AppText>
          <AppText variant="caption" tone={takeProfit ? 'default' : 'tertiary'} numeric>
            {takeProfit || 'Not set'}
          </AppText>
        </View>

        {!tradable ? (
          <View style={[styles.closedTag, { backgroundColor: colors.warningSoft }]}>
            <AppText variant="micro" tone="warning" weight="700">
              {status === 'halted' ? 'HALTED' : 'CLOSED'}
            </AppText>
          </View>
        ) : null}
      </Pressable>
    </View>
  );
});

const styles = StyleSheet.create({
  panel: { borderTopWidth: StyleSheet.hairlineWidth },
  mainRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.md,
  },
  volume: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    minWidth: 104,
  },
  volumeStep: { paddingHorizontal: spacing.md, paddingVertical: spacing.xs },
  volumeValue: { flex: 1, alignItems: 'center' },
  levelsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.lg,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  level: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  levelDivider: { width: 1, height: 10 },
  closedTag: {
    marginLeft: 'auto',
    paddingHorizontal: spacing.md,
    paddingVertical: 1,
    borderRadius: radius.sm,
  },
});
