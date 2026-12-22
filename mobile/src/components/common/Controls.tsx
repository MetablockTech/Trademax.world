import React, { memo, useCallback } from 'react';
import {
  Pressable,
  StyleSheet,
  Switch,
  TextInput,
  View,
  type KeyboardTypeOptions,
  type ViewStyle,
} from 'react-native';

import { fontSize, radius, spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import { decimalPlaces, toNumber } from '@/utils/decimal';

import { AppText } from './Text';

// ── Segmented control ────────────────────────────────────────────────

interface SegmentedProps<T extends string> {
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  style?: ViewStyle;
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  style,
}: SegmentedProps<T>): React.JSX.Element {
  const { colors } = useTheme();
  return (
    <View style={[styles.segmented, { backgroundColor: colors.surfaceSunken }, style]}>
      {options.map((option) => {
        const active = option.value === value;
        return (
          <Pressable
            key={option.value}
            onPress={() => onChange(option.value)}
            style={[
              styles.segment,
              active ? { backgroundColor: colors.surface, borderColor: colors.border } : null,
            ]}
          >
            <AppText
              variant="label"
              tone={active ? 'default' : 'tertiary'}
              weight={active ? '600' : '500'}
            >
              {option.label}
            </AppText>
          </Pressable>
        );
      })}
    </View>
  );
}

// ── Numeric field ────────────────────────────────────────────────────

interface NumericFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  suffix?: string;
  error?: string | null;
  editable?: boolean;
  /** Shown under the field, e.g. "Min 0.01 · Step 0.01". */
  hint?: string;
}

/**
 * A decimal input that keeps its value as a STRING.
 *
 * This is not incidental. The value typed here can become an order's limit
 * price, and it must reach the API layer byte-for-byte. Storing it as a
 * number — even briefly — would round 122500.10 and reprice the order
 * (spec 7). The field therefore sanitises CHARACTERS (digits, one
 * separator) and never normalises the VALUE: no trimming of trailing
 * zeros, no reformatting on blur, no clamping.
 */
export const NumericField = memo(function NumericField({
  label,
  value,
  onChange,
  placeholder,
  suffix,
  error,
  editable = true,
  hint,
}: NumericFieldProps) {
  const { colors } = useTheme();

  const handleChange = useCallback(
    (text: string) => {
      // Accept digits and a single decimal point. A comma is treated as a
      // decimal separator for locales that type it that way.
      const normalised = text.replace(/,/g, '.');
      if (normalised === '' || /^\d*\.?\d*$/.test(normalised)) {
        onChange(normalised);
      }
    },
    [onChange],
  );

  return (
    <View style={styles.field}>
      <AppText variant="micro" tone="tertiary" uppercase>
        {label}
      </AppText>
      <View
        style={[
          styles.inputWrapper,
          {
            borderColor: error ? colors.down : colors.border,
            backgroundColor: editable ? colors.surface : colors.surfaceSunken,
          },
        ]}
      >
        <TextInput
          value={value}
          onChangeText={handleChange}
          placeholder={placeholder}
          placeholderTextColor={colors.textTertiary}
          keyboardType="decimal-pad"
          editable={editable}
          style={[styles.input, { color: colors.text }]}
          selectTextOnFocus
        />
        {suffix ? (
          <AppText variant="caption" tone="tertiary">
            {suffix}
          </AppText>
        ) : null}
      </View>
      {error ? (
        <AppText variant="micro" tone="down">
          {error}
        </AppText>
      ) : hint ? (
        <AppText variant="micro" tone="tertiary">
          {hint}
        </AppText>
      ) : null}
    </View>
  );
});

// ── Stepper ──────────────────────────────────────────────────────────

interface StepperProps {
  label: string;
  value: string;
  step: string;
  min?: string;
  max?: string;
  onChange: (value: string) => void;
  error?: string | null;
  hint?: string;
}

/**
 * Volume stepper.
 *
 * Increments in the instrument's own lot step and renders at the step's
 * precision, so a 0.01-lot instrument never shows 0.30000000000000004.
 */
export const Stepper = memo(function Stepper({
  label,
  value,
  step,
  min,
  max,
  onChange,
  error,
  hint,
}: StepperProps) {
  const { colors } = useTheme();
  const places = decimalPlaces(step);

  const nudge = useCallback(
    (direction: 1 | -1) => {
      const stepNum = toNumber(step, 0.01);
      const next = toNumber(value, 0) + direction * stepNum;
      const lower = min !== undefined ? toNumber(min) : 0;
      const upper = max !== undefined ? toNumber(max) : Number.MAX_SAFE_INTEGER;
      const clamped = Math.min(Math.max(next, lower), upper);
      onChange(clamped.toFixed(places));
    },
    [value, step, min, max, onChange, places],
  );

  const handleChange = useCallback(
    (text: string) => {
      const normalised = text.replace(/,/g, '.');
      if (normalised === '' || /^\d*\.?\d*$/.test(normalised)) onChange(normalised);
    },
    [onChange],
  );

  return (
    <View style={styles.field}>
      <AppText variant="micro" tone="tertiary" uppercase>
        {label}
      </AppText>
      <View
        style={[
          styles.stepper,
          { borderColor: error ? colors.down : colors.border, backgroundColor: colors.surface },
        ]}
      >
        <Pressable
          onPress={() => nudge(-1)}
          style={[styles.stepButton, { borderRightColor: colors.border }]}
          hitSlop={4}
        >
          <AppText variant="heading" tone="secondary">
            −
          </AppText>
        </Pressable>
        <TextInput
          value={value}
          onChangeText={handleChange}
          keyboardType="decimal-pad"
          style={[styles.stepInput, { color: colors.text }]}
          selectTextOnFocus
        />
        <Pressable
          onPress={() => nudge(1)}
          style={[styles.stepButton, styles.stepButtonRight, { borderLeftColor: colors.border }]}
          hitSlop={4}
        >
          <AppText variant="heading" tone="secondary">
            +
          </AppText>
        </Pressable>
      </View>
      {error ? (
        <AppText variant="micro" tone="down">
          {error}
        </AppText>
      ) : hint ? (
        <AppText variant="micro" tone="tertiary">
          {hint}
        </AppText>
      ) : null}
    </View>
  );
});

// ── Text field ───────────────────────────────────────────────────────

interface TextFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  secure?: boolean;
  keyboardType?: KeyboardTypeOptions;
  // 'characters' included: an IFSC, a crypto network and a bank reference
  // are all upper-case by convention, and typing them in lower case then
  // having the app silently change them on submit reads as the field not
  // taking what was entered.
  autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters';
  error?: string | null;
  autoFocus?: boolean;
  /** When the field is left — the sign-up form judges a field then, not on every keystroke. */
  onBlur?: () => void;
}

export const TextField = memo(function TextField({
  label,
  value,
  onChange,
  placeholder,
  secure = false,
  keyboardType = 'default',
  autoCapitalize = 'none',
  error,
  autoFocus = false,
  onBlur,
}: TextFieldProps) {
  const { colors } = useTheme();
  return (
    <View style={styles.field}>
      <AppText variant="micro" tone="tertiary" uppercase>
        {label}
      </AppText>
      <View
        style={[
          styles.inputWrapper,
          { borderColor: error ? colors.down : colors.border, backgroundColor: colors.surface },
        ]}
      >
        <TextInput
          value={value}
          onChangeText={onChange}
          placeholder={placeholder}
          placeholderTextColor={colors.textTertiary}
          secureTextEntry={secure}
          keyboardType={keyboardType}
          autoCapitalize={autoCapitalize}
          autoCorrect={false}
          autoFocus={autoFocus}
          onBlur={onBlur}
          style={[styles.input, { color: colors.text }]}
        />
      </View>
      {error ? (
        <AppText variant="micro" tone="down">
          {error}
        </AppText>
      ) : null}
    </View>
  );
});

// ── Toggle row ───────────────────────────────────────────────────────

interface ToggleRowProps {
  label: string;
  description?: string;
  value: boolean;
  onChange: (value: boolean) => void;
}

export const ToggleRow = memo(function ToggleRow({
  label,
  description,
  value,
  onChange,
}: ToggleRowProps) {
  const { colors } = useTheme();
  return (
    <View style={[styles.toggleRow, { borderBottomColor: colors.border }]}>
      <View style={styles.toggleText}>
        <AppText variant="label" weight="500">
          {label}
        </AppText>
        {description ? (
          <AppText variant="caption" tone="tertiary">
            {description}
          </AppText>
        ) : null}
      </View>
      <Switch
        value={value}
        onValueChange={onChange}
        trackColor={{ false: colors.borderStrong, true: colors.accent }}
        thumbColor={colors.surface}
      />
    </View>
  );
});

const styles = StyleSheet.create({
  segmented: {
    flexDirection: 'row',
    borderRadius: radius.md,
    padding: 2,
    gap: 2,
  },
  segment: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: spacing.sm,
    borderRadius: radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'transparent',
  },
  field: { gap: spacing.xs },
  inputWrapper: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    paddingHorizontal: spacing.lg,
    height: 40,
    gap: spacing.md,
  },
  input: {
    flex: 1,
    fontSize: fontSize.medium,
    fontVariant: ['tabular-nums'],
    padding: 0,
  },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    height: 40,
    overflow: 'hidden',
  },
  stepButton: {
    width: 44,
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    borderRightWidth: StyleSheet.hairlineWidth,
  },
  stepButtonRight: { borderRightWidth: 0, borderLeftWidth: StyleSheet.hairlineWidth },
  stepInput: {
    flex: 1,
    textAlign: 'center',
    fontSize: fontSize.large,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    padding: 0,
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: spacing.lg,
    paddingHorizontal: spacing.lg,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: spacing.lg,
  },
  toggleText: { flex: 1, gap: 2 },
});
