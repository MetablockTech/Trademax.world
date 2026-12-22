import React, { memo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/common/Text';
import { radius, spacing } from '@/constants/theme';
import { useQuote } from '@/hooks/useQuote';
import { useTheme } from '@/hooks/useTheme';
import type { Instrument } from '@/types/market';
import { formatCompact, formatPercent, formatPrice } from '@/utils/format';

/**
 * The Markets screens' rows and cards. Each reads its OWN live quote, so a
 * tick re-renders one row, not the list (the Quotes tab's rule); the screen
 * holds the subscriptions for everything it shows.
 */

const changeTone = (c: number | null | undefined): 'up' | 'down' | 'tertiary' =>
  c === null || c === undefined || !Number.isFinite(c) || c === 0 ? 'tertiary' : c > 0 ? 'up' : 'down';

const ChangeText = ({ change }: { change: number | null | undefined }): React.JSX.Element => (
  <AppText variant="micro" weight="700" numeric tone={changeTone(change)}>
    {change === null || change === undefined ? '—' : formatPercent(change)}
  </AppText>
);

/** One instrument as a list row: symbol and name, live price and 24h change; volume when asked. */
export const QuoteRow = memo(function QuoteRow({
  instrument,
  onPress,
  showVolume = false,
  rank,
}: {
  instrument: Instrument;
  onPress: () => void;
  showVolume?: boolean;
  rank?: number;
}) {
  const { colors } = useTheme();
  const q = useQuote(instrument.symbol);
  return (
    <Pressable
      onPress={onPress}
      android_ripple={{ color: colors.surfaceSunken }}
      style={[styles.row, { borderBottomColor: colors.border }]}
      accessibilityRole="button"
      accessibilityLabel={instrument.symbol}
    >
      {rank !== undefined ? (
        <AppText variant="micro" tone="tertiary" numeric style={styles.rank}>
          {rank}
        </AppText>
      ) : null}
      <View style={styles.flex}>
        <AppText variant="label" weight="700" numberOfLines={1}>
          {instrument.symbol}
        </AppText>
        <AppText variant="micro" tone="tertiary" numberOfLines={1}>
          {showVolume && q?.volume ? `Vol ${formatCompact(q.volume)}` : instrument.name}
        </AppText>
      </View>
      <View style={styles.right}>
        <AppText variant="label" weight="600" numeric>
          {formatPrice(q?.last ?? q?.bid, instrument.pricePrecision)}
        </AppText>
        <ChangeText change={q?.changePercent} />
      </View>
    </Pressable>
  );
});

/** One instrument as a card (Most traded, futures rows). `caption` replaces the name. */
export const QuoteCard = memo(function QuoteCard({
  instrument,
  onPress,
  caption,
}: {
  instrument: Instrument;
  onPress: () => void;
  caption?: string;
}) {
  const { colors } = useTheme();
  const q = useQuote(instrument.symbol);
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [
        styles.card,
        { backgroundColor: colors.surface, borderColor: colors.border, opacity: pressed ? 0.75 : 1 },
      ]}
      accessibilityRole="button"
      accessibilityLabel={instrument.symbol}
    >
      <AppText variant="label" weight="700" numberOfLines={1}>
        {instrument.symbol}
      </AppText>
      <AppText variant="micro" tone="tertiary" numberOfLines={1}>
        {caption ?? instrument.name}
      </AppText>
      <AppText variant="heading" weight="700" numeric numberOfLines={1}>
        {formatPrice(q?.last ?? q?.bid, instrument.pricePrecision)}
      </AppText>
      <ChangeText change={q?.changePercent} />
    </Pressable>
  );
});

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  right: { alignItems: 'flex-end', gap: 1 },
  rank: { width: 18 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  card: {
    width: 148,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.lg,
    padding: spacing.md,
    gap: 2,
  },
});
