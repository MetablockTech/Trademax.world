import * as Haptics from 'expo-haptics';
import React, { memo, useCallback } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View, type ViewStyle } from 'react-native';

import { radius, spacing } from '@/constants/theme';
import type { OrderSide } from '@/constants/trading';
import { useTheme } from '@/hooks/useTheme';
import { useSettingsStore } from '@/store/settingsStore';

import { AppText } from './Text';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
type Size = 'sm' | 'md' | 'lg';

interface ButtonProps {
  label: string;
  onPress: () => void;
  variant?: Variant;
  size?: Size;
  disabled?: boolean;
  loading?: boolean;
  fullWidth?: boolean;
  style?: ViewStyle;
  haptic?: boolean;
}

export const Button = memo(function Button({
  label,
  onPress,
  variant = 'primary',
  size = 'md',
  disabled = false,
  loading = false,
  fullWidth = false,
  style,
  haptic = false,
}: ButtonProps) {
  const { colors } = useTheme();
  const hapticsEnabled = useSettingsStore((s) => s.haptics);

  const handlePress = useCallback(() => {
    if (haptic && hapticsEnabled) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    onPress();
  }, [haptic, hapticsEnabled, onPress]);

  const background: Record<Variant, string> = {
    primary: colors.accent,
    secondary: colors.surfaceAlt,
    ghost: 'transparent',
    danger: colors.danger,
  };

  const textTone: Record<Variant, 'inverse' | 'default' | 'accent' | 'onAccent'> = {
    primary: 'onAccent',
    secondary: 'default',
    ghost: 'accent',
    danger: 'inverse',
  };

  const height: Record<Size, number> = { sm: 32, md: 40, lg: 48 };
  const inactive = disabled || loading;

  return (
    <Pressable
      onPress={handlePress}
      disabled={inactive}
      android_ripple={variant === 'ghost' ? undefined : { color: '#00000022' }}
      style={({ pressed }) => [
        styles.button,
        {
          height: height[size],
          backgroundColor: background[variant],
          borderColor: variant === 'secondary' ? colors.border : 'transparent',
          borderWidth: variant === 'secondary' ? StyleSheet.hairlineWidth : 0,
          opacity: inactive ? 0.45 : pressed ? 0.85 : 1,
        },
        fullWidth ? styles.fullWidth : null,
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator size="small" color={variant === 'primary' ? colors.onAccent : colors.accent} />
      ) : (
        <AppText variant="label" tone={textTone[variant]} weight="600">
          {label}
        </AppText>
      )}
    </Pressable>
  );
});

interface SideButtonProps {
  side: OrderSide;
  price: string;
  /** Small caption above the price, e.g. "Bid" / "Ask". */
  caption?: string;
  onPress: () => void;
  /**
   * The way to the full order ticket when the short press trades.
   * A heavier haptic marks it, because it is a different action.
   */
  onLongPress?: () => void;
  disabled?: boolean;
  compact?: boolean;
}

/**
 * The BUY / SELL button.
 *
 * Green and red appear here because the action IS directional — but the
 * label always spells out the side too. Colour alone would make the most
 * consequential control in the app unusable for a colour-blind trader.
 */
export const SideButton = memo(function SideButton({
  side,
  price,
  caption,
  onPress,
  onLongPress,
  disabled = false,
  compact = false,
}: SideButtonProps) {
  const { colors } = useTheme();
  const hapticsEnabled = useSettingsStore((s) => s.haptics);

  const handlePress = useCallback(() => {
    if (hapticsEnabled) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    onPress();
  }, [hapticsEnabled, onPress]);

  const handleLongPress = useCallback(() => {
    if (!onLongPress) return;
    if (hapticsEnabled) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
    onLongPress();
  }, [hapticsEnabled, onLongPress]);

  const isBuy = side === 'BUY';
  const background = isBuy ? colors.up : colors.down;

  return (
    <Pressable
      onPress={handlePress}
      onLongPress={onLongPress ? handleLongPress : undefined}
      delayLongPress={350}
      disabled={disabled}
      android_ripple={{ color: '#00000022' }}
      style={({ pressed }) => [
        styles.sideButton,
        compact ? styles.sideButtonCompact : null,
        { backgroundColor: background, opacity: disabled ? 0.4 : pressed ? 0.85 : 1 },
      ]}
    >
      <AppText variant="micro" tone="inverse" uppercase weight="700">
        {side}
      </AppText>
      <AppText variant="label" tone="inverse" numeric weight="600" numberOfLines={1}>
        {price}
      </AppText>
      {caption ? (
        <AppText variant="micro" tone="inverse" style={styles.sideCaption}>
          {caption}
        </AppText>
      ) : null}
    </Pressable>
  );
});

interface IconButtonProps {
  onPress: () => void;
  children: React.ReactNode;
  disabled?: boolean;
  accessibilityLabel: string;
}

export const IconButton = memo(function IconButton({
  onPress,
  children,
  disabled,
  accessibilityLabel,
}: IconButtonProps) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      // 40pt keeps the tap target usable one-handed even though the glyph
      // is small enough to suit a dense toolbar.
      hitSlop={8}
      style={({ pressed }) => [
        styles.iconButton,
        { opacity: disabled ? 0.4 : pressed ? 0.6 : 1, backgroundColor: pressed ? colors.surfaceSunken : 'transparent' },
      ]}
    >
      {children}
    </Pressable>
  );
});

/** Small on/off chip used for chart type, timeframe and filters. */
interface ChipProps {
  label: string;
  active: boolean;
  onPress: () => void;
  compact?: boolean;
}

export const Chip = memo(function Chip({ label, active, onPress, compact = false }: ChipProps) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [
        styles.chip,
        compact ? styles.chipCompact : null,
        {
          backgroundColor: active ? colors.accentSoft : 'transparent',
          borderColor: active ? colors.accent : colors.border,
          opacity: pressed ? 0.7 : 1,
        },
      ]}
    >
      <AppText variant="caption" tone={active ? 'accent' : 'secondary'} weight={active ? '600' : '500'}>
        {label}
      </AppText>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  button: {
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xl,
  },
  fullWidth: { alignSelf: 'stretch' },
  sideButton: {
    flex: 1,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: spacing.md,
    gap: 1,
    minHeight: 52,
  },
  sideButtonCompact: { minHeight: 44, paddingVertical: spacing.sm },
  sideCaption: { opacity: 0.85 },
  iconButton: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.md,
  },
  chip: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
  },
  chipCompact: { paddingHorizontal: spacing.md, paddingVertical: spacing.xs },
});
