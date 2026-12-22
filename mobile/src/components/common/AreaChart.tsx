import React, { memo } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Line, Path } from 'react-native-svg';

import { AppText } from '@/components/common/Text';
import { useTheme } from '@/hooks/useTheme';

/**
 * An equity line with its area filled — green when it ends above where it
 * started, red otherwise. `baseline` (the starting equity, or zero for a
 * cumulative P&L curve) is drawn dashed when it falls inside the range.
 *
 * Drawn with react-native-svg, no chart library. Display only; every figure
 * comes from the server. (It used to live with the copy-trading charts; the
 * Funds overview is its one user now that Copy Trading is gone.)
 */
export const AreaChart = memo(function AreaChart({
  values,
  baseline,
  height = 160,
  emptyLabel = 'Not enough data yet.',
}: {
  values: readonly number[];
  baseline?: number;
  height?: number;
  emptyLabel?: string;
}) {
  const { colors } = useTheme();
  if (values.length < 2) {
    return (
      <View style={[styles.empty, { height }]}>
        <AppText variant="caption" tone="tertiary">
          {emptyLabel}
        </AppText>
      </View>
    );
  }

  const W = 600;
  const H = height;
  const P = 4;
  const min = Math.min(...values, baseline ?? Infinity);
  const max = Math.max(...values, baseline ?? -Infinity);
  const span = Math.max(max - min, 1e-9);
  const stepX = (W - P * 2) / (values.length - 1);
  const y = (v: number): number => H - P - ((v - min) / span) * (H - P * 2);
  const pts = values.map((v, i) => [P + i * stepX, y(v)] as const);
  const up = (values[values.length - 1] ?? 0) >= (values[0] ?? 0);
  const stroke = up ? colors.up : colors.down;
  const line = pts.map((p, i) => `${i ? 'L' : 'M'} ${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ');
  const first = pts[0];
  const last = pts[pts.length - 1];
  const area = first && last
    ? `${line} L ${last[0].toFixed(1)} ${H - P} L ${first[0].toFixed(1)} ${H - P} Z`
    : '';

  return (
    <Svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
      {baseline !== undefined && baseline >= min && baseline <= max ? (
        <Line
          x1={P}
          x2={W - P}
          y1={y(baseline)}
          y2={y(baseline)}
          stroke={colors.textTertiary}
          strokeWidth={1}
          strokeDasharray="4 4"
          opacity={0.6}
        />
      ) : null}
      <Path d={area} fill={stroke} opacity={0.14} />
      <Path d={line} fill="none" stroke={stroke} strokeWidth={2.4} strokeLinejoin="round" strokeLinecap="round" />
    </Svg>
  );
});

const styles = StyleSheet.create({
  empty: { alignItems: 'center', justifyContent: 'center' },
});
