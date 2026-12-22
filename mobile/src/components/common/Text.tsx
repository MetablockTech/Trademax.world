import React, { memo } from 'react';
import { StyleSheet, Text, type TextProps, type TextStyle } from 'react-native';

import { fontSize } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';

type Variant = 'display' | 'title' | 'heading' | 'body' | 'label' | 'caption' | 'micro';
/** `onAccent`: a label sitting ON an accent fill (dark or white by contrast with the brand colour). */
type Tone = 'default' | 'secondary' | 'tertiary' | 'accent' | 'up' | 'down' | 'warning' | 'inverse' | 'onAccent';

interface Props extends TextProps {
  variant?: Variant;
  tone?: Tone;
  weight?: '400' | '500' | '600' | '700';
  /** Tabular figures — use for anything in a column that must align. */
  numeric?: boolean;
  uppercase?: boolean;
}

const VARIANT_STYLE: Record<Variant, TextStyle> = {
  display: { fontSize: fontSize.xxl, fontWeight: '600', letterSpacing: -0.4 },
  title: { fontSize: fontSize.xl, fontWeight: '600', letterSpacing: -0.2 },
  heading: { fontSize: fontSize.large, fontWeight: '600' },
  body: { fontSize: fontSize.body, fontWeight: '400' },
  label: { fontSize: fontSize.small, fontWeight: '500' },
  caption: { fontSize: fontSize.tiny, fontWeight: '400' },
  micro: { fontSize: fontSize.micro, fontWeight: '500', letterSpacing: 0.3 },
};

/**
 * The app's only text primitive.
 *
 * Centralising it is what makes the terminal look like one product: every
 * size, weight and tone comes from the same small set, and `numeric`
 * guarantees that a price column never shifts as digits change width.
 */
export const AppText = memo(function AppText({
  variant = 'body',
  tone = 'default',
  weight,
  numeric = false,
  uppercase = false,
  style,
  children,
  ...rest
}: Props) {
  const { colors } = useTheme();

  const toneColor: Record<Tone, string> = {
    default: colors.text,
    secondary: colors.textSecondary,
    tertiary: colors.textTertiary,
    accent: colors.accent,
    up: colors.up,
    down: colors.down,
    warning: colors.warning,
    inverse: colors.surface,
    onAccent: colors.onAccent,
  };

  return (
    <Text
      {...rest}
      style={[
        VARIANT_STYLE[variant],
        { color: toneColor[tone] },
        weight ? { fontWeight: weight } : null,
        numeric ? styles.numeric : null,
        uppercase ? styles.uppercase : null,
        style,
      ]}
    >
      {children}
    </Text>
  );
});

/**
 * A price split so the pip digits read larger than the rest — the
 * convention on trading terminals, where the pip is what the eye hunts
 * for and the leading digits rarely change.
 */
interface PriceTextProps {
  head: string;
  pip: string;
  tail?: string;
  color: string;
  size?: number;
}

export const PriceText = memo(function PriceText({
  head,
  pip,
  tail,
  color,
  size = fontSize.large,
}: PriceTextProps) {
  return (
    <Text style={[styles.priceRow, { color, fontSize: size }]} numberOfLines={1}>
      {head}
      <Text style={{ fontSize: size * 1.25, fontWeight: '600' }}>{pip}</Text>
      {tail ? <Text style={{ fontSize: size * 0.8 }}>{tail}</Text> : null}
    </Text>
  );
});

const styles = StyleSheet.create({
  numeric: { fontVariant: ['tabular-nums'] },
  uppercase: { textTransform: 'uppercase' },
  priceRow: {
    fontVariant: ['tabular-nums'],
    fontWeight: '500',
    letterSpacing: -0.2,
  },
});
