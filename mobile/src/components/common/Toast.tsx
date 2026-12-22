import React, { memo, useEffect, useRef } from 'react';
import { Animated, Easing, Pressable, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText } from '@/components/common/Text';
import { fontSize, radius, spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';

export type ToastTone = 'default' | 'accent' | 'down' | 'warning';

export interface ToastSpec {
  /** One line, the thing that happened. */
  title: string;
  /** What the server actually said about it. */
  message?: string;
  tone?: ToastTone;
}

interface Props {
  spec: ToastSpec | null;
  onDismiss: () => void;
  /** Milliseconds on screen. Long enough to read a rejection reason. */
  duration?: number;
}

/**
 * A transient message over whatever screen is showing.
 *
 * Mounted ONCE, above the navigator, rather than inside the screen that
 * causes it. An order ticket closes the moment it submits, so a toast owned by
 * the ticket would unmount before it could be read — which is exactly why
 * placing an order used to give no feedback at all.
 *
 * It never blocks: no modal, no backdrop, `pointerEvents` off everywhere but
 * the card itself. A confirmation that has to be dismissed before the next
 * order can be placed is worse than none on a screen people use in a hurry.
 */
export const Toast = memo(function Toast({ spec, onDismiss, duration = 4000 }: Props) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const anim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!spec) return;

    anim.setValue(0);
    Animated.timing(anim, {
      toValue: 1,
      duration: 180,
      easing: Easing.out(Easing.quad),
      useNativeDriver: true,
    }).start();

    const timer = setTimeout(() => {
      Animated.timing(anim, {
        toValue: 0,
        duration: 160,
        easing: Easing.in(Easing.quad),
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (finished) onDismiss();
      });
    }, duration);

    return () => clearTimeout(timer);
  }, [anim, duration, onDismiss, spec]);

  if (!spec) return null;

  const tint =
    spec.tone === 'down'
      ? colors.down
      : spec.tone === 'warning'
        ? colors.warning
        : spec.tone === 'accent'
          ? colors.accent
          : colors.textSecondary;

  return (
    <Animated.View
      pointerEvents="box-none"
      style={[
        styles.host,
        // Clear of the tab bar, which is what sits at the bottom of every
        // screen that can place an order.
        { bottom: insets.bottom + 72 },
        {
          opacity: anim,
          transform: [{ translateY: anim.interpolate({ inputRange: [0, 1], outputRange: [16, 0] }) }],
        },
      ]}
    >
      <Pressable
        onPress={onDismiss}
        style={[
          styles.card,
          {
            backgroundColor: colors.surfaceAlt,
            borderColor: colors.borderStrong,
            // The tone rides on a left rule rather than the whole card: a
            // fully red toast reads as an app error, and a rejected order is
            // the broker's answer, not a crash.
            borderLeftColor: tint,
          },
        ]}
        accessibilityRole="button"
        accessibilityLabel={`${spec.title}. ${spec.message ?? ''} Tap to dismiss.`}
      >
        <AppText style={[styles.title, { color: tint }]} weight="700" numberOfLines={2}>
          {spec.title}
        </AppText>
        {spec.message ? (
          <AppText style={styles.message} tone="secondary" numberOfLines={3}>
            {spec.message}
          </AppText>
        ) : null}
      </Pressable>
    </Animated.View>
  );
});

const styles = StyleSheet.create({
  host: { position: 'absolute', left: 0, right: 0, paddingHorizontal: spacing.md },
  card: {
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderLeftWidth: 3,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.lg,
    gap: 2,
    elevation: 10,
    shadowColor: '#000',
    shadowOpacity: 0.45,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 6 },
  },
  title: { fontSize: fontSize.medium },
  message: { fontSize: fontSize.small },
});
