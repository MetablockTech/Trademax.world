import React, { memo } from 'react';
import { StyleSheet, View } from 'react-native';

import { AppText } from '@/components/common/Text';
import { fontSize, spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';

/**
 * The leader run. Long enough to cross the widest phone; the row clips it.
 */
const DOTS = '·'.repeat(120);

interface Props {
  label: string;
  value: string;
  /** Colour for the figure. Defaults to ordinary text. */
  tint?: string;
  /** Larger type for an account block; the default suits a summary strip. */
  emphasis?: boolean;
}

/**
 * Label · · · · · · value — one line of a statement.
 *
 * The dots are a real run of characters rather than a border, so the label
 * stays hard left and the figure hard right at any width and the eye can
 * track across. That is the whole job of a leader line, and it is why a
 * terminal prints account figures this way instead of in a grid: the labels
 * differ in length, the numbers must still line up.
 */
export const LeaderRow = memo(function LeaderRow({
  label,
  value,
  tint,
  emphasis = false,
}: Props) {
  const { colors } = useTheme();
  const size = emphasis ? fontSize.medium : fontSize.body;

  return (
    <View style={styles.row}>
      <AppText style={[styles.label, { fontSize: size }]} weight="500">
        {label}:
      </AppText>
      <AppText
        style={[styles.dots, { color: colors.textTertiary }]}
        numberOfLines={1}
        ellipsizeMode="clip"
      >
        {DOTS}
      </AppText>
      <AppText
        style={[styles.value, { fontSize: size, color: tint ?? colors.text }]}
        weight="700"
        numeric
      >
        {value}
      </AppText>
    </View>
  );
});

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.xs },
  label: {},
  dots: { flex: 1, fontSize: fontSize.small, letterSpacing: 2 },
  value: {},
});
