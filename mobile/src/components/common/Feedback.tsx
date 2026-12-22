import React, { memo, useEffect } from 'react';
import { ActivityIndicator, StyleSheet, View, type ViewStyle } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';

import { radius, spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import type { NormalisedError } from '@/types/api';

import { Button } from './Button';
import { AppText } from './Text';

/**
 * Shimmering placeholder.
 *
 * Skeletons here mirror the ROW GEOMETRY they stand in for, so the list
 * does not reflow when data lands — a quote list that jumps as it loads
 * reads as unstable, which is the last impression a trading app wants.
 */
export const Skeleton = memo(function Skeleton({
  width,
  height = 12,
  style,
}: {
  width: number | string;
  height?: number;
  style?: ViewStyle;
}) {
  const { colors } = useTheme();
  const opacity = useSharedValue(0.4);

  useEffect(() => {
    opacity.value = withRepeat(
      withSequence(withTiming(0.85, { duration: 700 }), withTiming(0.4, { duration: 700 })),
      -1,
      true,
    );
  }, [opacity]);

  const animatedStyle = useAnimatedStyle(() => ({ opacity: opacity.value }));

  return (
    <Animated.View
      style={[
        { width: width as number, height, backgroundColor: colors.skeleton, borderRadius: radius.sm },
        animatedStyle,
        style,
      ]}
    />
  );
});

/** Skeleton shaped like a quote row. */
export const QuoteRowSkeleton = memo(function QuoteRowSkeleton() {
  const { colors } = useTheme();
  return (
    <View style={[styles.skeletonRow, { borderBottomColor: colors.border }]}>
      <View style={styles.skeletonLeft}>
        <Skeleton width={54} height={9} />
        <Skeleton width={78} height={13} style={{ marginTop: 6 }} />
        <Skeleton width={62} height={9} style={{ marginTop: 6 }} />
      </View>
      <View style={styles.skeletonRight}>
        <Skeleton width={120} height={16} />
        <Skeleton width={140} height={9} style={{ marginTop: 8 }} />
      </View>
    </View>
  );
});

export const LoadingView = memo(function LoadingView({ label }: { label?: string }) {
  const { colors } = useTheme();
  return (
    <View style={styles.centered}>
      <ActivityIndicator color={colors.accent} />
      {label ? (
        <AppText variant="caption" tone="tertiary" style={styles.centeredText}>
          {label}
        </AppText>
      ) : null}
    </View>
  );
});

interface EmptyStateProps {
  title: string;
  message?: string;
  actionLabel?: string;
  onAction?: () => void;
}

export const EmptyState = memo(function EmptyState({
  title,
  message,
  actionLabel,
  onAction,
}: EmptyStateProps) {
  return (
    <View style={styles.centered}>
      <AppText variant="heading" tone="secondary">
        {title}
      </AppText>
      {message ? (
        <AppText variant="body" tone="tertiary" style={styles.centeredText}>
          {message}
        </AppText>
      ) : null}
      {actionLabel && onAction ? (
        <Button label={actionLabel} onPress={onAction} variant="secondary" size="sm" style={styles.emptyAction} />
      ) : null}
    </View>
  );
});

/**
 * Error presentation.
 *
 * Renders `error.message` ONLY — that string has already been through the
 * normaliser, so it is guaranteed to be trader-readable and free of
 * status codes, SDK names and stack traces (spec 24).
 */
export const ErrorView = memo(function ErrorView({
  error,
  onRetry,
}: {
  error: NormalisedError;
  onRetry?: () => void;
}) {
  return (
    <View style={styles.centered}>
      <AppText variant="heading" tone="secondary">
        Something needs attention
      </AppText>
      <AppText variant="body" tone="tertiary" style={styles.centeredText}>
        {error.message}
      </AppText>
      {onRetry && error.retryable ? (
        <Button label="Try again" onPress={onRetry} variant="secondary" size="sm" style={styles.emptyAction} />
      ) : null}
    </View>
  );
});

/** Inline warning strip — used for stale data and margin notices. */
export const Banner = memo(function Banner({
  message,
  tone = 'warning',
}: {
  message: string;
  tone?: 'warning' | 'danger' | 'info';
}) {
  const { colors } = useTheme();
  const background =
    tone === 'danger' ? colors.downSoft : tone === 'info' ? colors.accentSoft : colors.warningSoft;
  const textTone = tone === 'danger' ? 'down' : tone === 'info' ? 'accent' : 'warning';

  return (
    <View style={[styles.banner, { backgroundColor: background }]}>
      <AppText variant="caption" tone={textTone} weight="500">
        {message}
      </AppText>
    </View>
  );
});

const styles = StyleSheet.create({
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xxl,
    gap: spacing.md,
  },
  centeredText: { textAlign: 'center' },
  emptyAction: { marginTop: spacing.md },
  skeletonRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.lg,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  skeletonLeft: { flex: 1 },
  skeletonRight: { alignItems: 'flex-end' },
  banner: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    alignItems: 'center',
  },
});
