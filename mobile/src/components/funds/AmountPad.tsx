import React, { memo, useCallback } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';

import { AppText } from '@/components/common/Text';
import { fontSize, radius, spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import { currencySymbol } from '@/utils/format';

interface Quick {
  label: string;
  /** The exact string to put in the field — never a number. */
  value: string;
}

interface Props {
  value: string;
  onChange: (value: string) => void;
  currency: string;
  /** Printed under the figure, e.g. "Available 12 100.00". */
  hint?: string;
  error?: string;
  /** Optional shortcut chips under the field. */
  quick?: readonly Quick[];
}

/**
 * The amount, as the one thing on screen.
 *
 * A deposit or a withdrawal is a single decision — how much — and everything
 * else on the form is detail about where it goes. So the figure is set at
 * display size and centred rather than boxed into a labelled row the same
 * height as "Sender name (optional)". It is the same reason an order ticket
 * puts volume above everything else.
 *
 * The value stays a STRING throughout, like `NumericField`: it is sent to the
 * API byte-for-byte, and turning it into a number even briefly would round
 * 12500.10 and move money the trader did not ask to move. The field therefore
 * sanitises CHARACTERS and never normalises the VALUE — no trimmed zeros, no
 * reformatting on blur, no clamping.
 */
export const AmountPad = memo(function AmountPad({
  value,
  onChange,
  currency,
  hint,
  error,
  quick,
}: Props) {
  const { colors } = useTheme();

  const handleChange = useCallback(
    (text: string) => {
      // Digits and one separator. A comma is treated as a decimal point for
      // locales that type it that way.
      const normalised = text.replace(/,/g, '.');
      if (normalised === '' || /^\d*\.?\d*$/.test(normalised)) onChange(normalised);
    },
    [onChange],
  );

  return (
    <View style={[styles.wrap, { backgroundColor: colors.surface, borderBottomColor: colors.border }]}>
      <View style={styles.figure}>
        <AppText style={[styles.symbol, { color: colors.textTertiary }]} weight="600">
          {currencySymbol(currency)}
        </AppText>
        <TextInput
          value={value}
          onChangeText={handleChange}
          placeholder="0.00"
          placeholderTextColor={colors.textTertiary}
          keyboardType="decimal-pad"
          selectTextOnFocus
          style={[styles.input, { color: error ? colors.down : colors.text }]}
          accessibilityLabel={`Amount in ${currency}`}
        />
      </View>

      {error ? (
        <AppText style={styles.hint} tone="down">
          {error}
        </AppText>
      ) : hint ? (
        <AppText style={styles.hint} tone="tertiary" numeric>
          {hint}
        </AppText>
      ) : null}

      {quick && quick.length > 0 ? (
        <View style={styles.quick}>
          {quick.map((q) => (
            <Pressable
              key={q.label}
              onPress={() => onChange(q.value)}
              android_ripple={{ color: colors.surfaceSunken }}
              style={[styles.chip, { borderColor: colors.borderStrong }]}
              accessibilityRole="button"
              accessibilityLabel={`Set amount to ${q.label}`}
            >
              <AppText style={styles.chipLabel} tone="secondary" weight="600">
                {q.label}
              </AppText>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  wrap: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.xl,
    paddingBottom: spacing.lg,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: spacing.sm,
  },
  figure: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
  symbol: { fontSize: fontSize.xl },
  // A fixed height keeps the block from jumping as the figure grows; the
  // input is centred so the number reads as a heading, not as a form field.
  input: {
    minWidth: 120,
    height: 48,
    fontSize: 34,
    fontWeight: '700',
    letterSpacing: -0.5,
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
    padding: 0,
  },
  hint: { fontSize: fontSize.small, textAlign: 'center' },
  quick: { flexDirection: 'row', justifyContent: 'center', gap: spacing.sm, paddingTop: spacing.xs },
  chip: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  chipLabel: { fontSize: fontSize.small },
});
