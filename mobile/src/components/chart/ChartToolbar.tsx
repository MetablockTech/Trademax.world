import React, { memo, useCallback } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/common/Text';
import { radius, spacing } from '@/constants/theme';
import { TIMEFRAMES, type TimeframeId } from '@/constants/timeframes';
import { useTheme } from '@/hooks/useTheme';

export type ChartType = 'candlestick' | 'line' | 'area';

interface TimeframeBarProps {
  value: TimeframeId;
  onChange: (timeframe: TimeframeId) => void;
}

/**
 * Timeframe selector.
 *
 * A horizontal strip rather than the radial menu a desktop terminal uses:
 * one tap, no gesture to learn, and the current selection is always
 * visible without opening anything.
 */
export const TimeframeBar = memo(function TimeframeBar({ value, onChange }: TimeframeBarProps) {
  const { colors } = useTheme();

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.strip}
      style={[styles.stripContainer, { borderBottomColor: colors.border }]}
    >
      {TIMEFRAMES.map((timeframe) => {
        const active = timeframe.id === value;
        return (
          <Pressable
            key={timeframe.id}
            onPress={() => onChange(timeframe.id)}
            style={[
              styles.timeframe,
              active ? { backgroundColor: colors.accentSoft } : null,
            ]}
            hitSlop={4}
          >
            <AppText
              variant="caption"
              tone={active ? 'accent' : 'tertiary'}
              weight={active ? '700' : '500'}
            >
              {timeframe.label}
            </AppText>
            {/* Marks a timeframe the client aggregates rather than one the
                server serves directly, so the distinction is never hidden. */}
            {timeframe.derivedFrom ? (
              <View style={[styles.derivedDot, { backgroundColor: colors.textTertiary }]} />
            ) : null}
          </Pressable>
        );
      })}
    </ScrollView>
  );
});

interface ChartControlsProps {
  chartType: ChartType;
  onChartType: (type: ChartType) => void;
  showVolume: boolean;
  onToggleVolume: () => void;
  indicatorCount: number;
  onOpenIndicators: () => void;
  following: boolean;
  onScrollToRealtime: () => void;
}

const CHART_TYPE_GLYPH: Record<ChartType, string> = {
  candlestick: '▮',
  line: '⁄',
  area: '◣',
};

export const ChartControls = memo(function ChartControls({
  chartType,
  onChartType,
  showVolume,
  onToggleVolume,
  indicatorCount,
  onOpenIndicators,
  following,
  onScrollToRealtime,
}: ChartControlsProps) {
  const { colors } = useTheme();

  const cycleType = useCallback(() => {
    const order: ChartType[] = ['candlestick', 'line', 'area'];
    const index = order.indexOf(chartType);
    onChartType(order[(index + 1) % order.length] as ChartType);
  }, [chartType, onChartType]);

  return (
    <View style={[styles.controls, { borderBottomColor: colors.border }]}>
      <ToolButton label={CHART_TYPE_GLYPH[chartType]} onPress={cycleType} accessibilityLabel="Chart type" />
      <ToolButton
        label="Vol"
        active={showVolume}
        onPress={onToggleVolume}
        accessibilityLabel="Toggle volume"
      />
      <ToolButton
        label={indicatorCount > 0 ? `ƒ ${indicatorCount}` : 'ƒ'}
        active={indicatorCount > 0}
        onPress={onOpenIndicators}
        accessibilityLabel="Indicators"
      />

      <View style={styles.spacer} />

      {/* Appears only when the trader has panned away — tapping it returns
          to the live edge and re-arms auto-follow. */}
      {!following ? (
        <Pressable
          onPress={onScrollToRealtime}
          style={[styles.liveButton, { backgroundColor: colors.accentSoft }]}
        >
          <AppText variant="micro" tone="accent" weight="700">
            GO LIVE ›
          </AppText>
        </Pressable>
      ) : null}
    </View>
  );
});

const ToolButton = memo(function ToolButton({
  label,
  onPress,
  active = false,
  accessibilityLabel,
}: {
  label: string;
  onPress: () => void;
  active?: boolean;
  accessibilityLabel: string;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={({ pressed }) => [
        styles.toolButton,
        {
          backgroundColor: active ? colors.accentSoft : 'transparent',
          borderColor: active ? colors.accent : colors.border,
          opacity: pressed ? 0.6 : 1,
        },
      ]}
    >
      <AppText variant="caption" tone={active ? 'accent' : 'secondary'} weight="600">
        {label}
      </AppText>
    </Pressable>
  );
});

/** Crosshair readout — OHLC of the bar under the trader's finger. */
interface CrosshairBarProps {
  time: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  precision: number;
  /** The price under the finger — with onAlert, shows "Alert" to set one there. */
  price?: number | null;
  onAlert?: () => void;
}

export const CrosshairBar = memo(function CrosshairBar({
  time,
  open,
  high,
  low,
  close,
  precision,
  price = null,
  onAlert,
}: CrosshairBarProps) {
  const { colors } = useTheme();
  if (time === null) return null;

  const rising = open !== null && close !== null && close >= open;
  const tone = rising ? 'up' : 'down';
  const fmt = (value: number | null): string => (value === null ? '—' : value.toFixed(precision));

  return (
    <View style={[styles.crosshair, { backgroundColor: colors.surfaceAlt }]}>
      <AppText variant="micro" tone="tertiary" numeric>
        {new Date(time * 1000).toLocaleString(undefined, {
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })}
      </AppText>
      <View style={styles.ohlcRow}>
        <Ohlc label="O" value={fmt(open)} tone={tone} />
        <Ohlc label="H" value={fmt(high)} tone={tone} />
        <Ohlc label="L" value={fmt(low)} tone={tone} />
        <Ohlc label="C" value={fmt(close)} tone={tone} />
        {onAlert && price !== null && Number.isFinite(price) ? (
          <Pressable
            onPress={onAlert}
            hitSlop={8}
            style={[styles.alertChip, { borderColor: colors.warning }]}
            accessibilityRole="button"
            accessibilityLabel={`Set an alert at ${price.toFixed(precision)}`}
          >
            <AppText variant="micro" weight="700" tone="warning" numeric>
              + Alert {price.toFixed(precision)}
            </AppText>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
});

const Ohlc = memo(function Ohlc({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone: 'up' | 'down';
}) {
  return (
    <View style={styles.ohlcCell}>
      <AppText variant="micro" tone="tertiary">
        {label}
      </AppText>
      <AppText variant="micro" tone={tone} numeric weight="600">
        {value}
      </AppText>
    </View>
  );
});

const styles = StyleSheet.create({
  stripContainer: { flexGrow: 0, borderBottomWidth: StyleSheet.hairlineWidth },
  strip: { paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, gap: spacing.xs },
  timeframe: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radius.sm,
    minWidth: 40,
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 3,
  },
  derivedDot: { width: 3, height: 3, borderRadius: 2 },
  controls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  toolButton: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs,
    borderRadius: radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    minWidth: 40,
    alignItems: 'center',
  },
  spacer: { flex: 1 },
  liveButton: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs,
    borderRadius: radius.pill,
  },
  crosshair: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    gap: 2,
  },
  ohlcRow: { flexDirection: 'row', gap: spacing.lg },
  ohlcCell: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  alertChip: {
    marginLeft: 'auto',
    paddingHorizontal: spacing.sm,
    paddingVertical: 1,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
});
