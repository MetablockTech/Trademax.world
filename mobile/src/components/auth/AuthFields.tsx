import React, { memo, useMemo, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';

import { BrandLogo, useHasBrandLogo } from '@/components/common/BrandLogo';
import { IconButton } from '@/components/common/Button';
import { KeyboardAvoider } from '@/components/common/KeyboardAvoider';
import { BackIcon } from '@/components/common/MenuIcons';
import { Screen } from '@/components/common/Screen';
import { SearchField } from '@/components/common/SearchField';
import { Sheet } from '@/components/common/Sheet';
import { AppText } from '@/components/common/Text';
import { fontSize, radius, spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import { COUNTRY_OPTIONS, PASSWORD_STRENGTH_LABELS, countryName, passwordStrength } from '@/utils/authForms';

/**
 * The signed-out screens' shared pieces — the web's AuthShell, PasswordInput,
 * the Register page's country select and strength meter, and the reset
 * code entry.
 */

/* ── Shell ────────────────────────────────────────────────────────────── */

/**
 * The frame every signed-out screen sits in: the app's mark, a title and a
 * line under it, then the form — scrolled, and kept above the keyboard.
 */
export const AuthShell = ({
  title,
  subtitle,
  onBack,
  children,
}: {
  title: string;
  subtitle?: string;
  /** Present on every screen but sign-in: back to where the trader came from. */
  onBack?: () => void;
  children: ReactNode;
}): React.JSX.Element => {
  const hasLogo = useHasBrandLogo();
  return (
    <Screen edges={['top', 'bottom']}>
      {onBack ? (
        <View style={styles.backRow}>
          <IconButton onPress={onBack} accessibilityLabel="Back">
            <BackIcon />
          </IconButton>
        </View>
      ) : null}
      <KeyboardAvoider style={styles.flex}>
        <ScrollView contentContainerStyle={styles.shell} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          <View style={styles.brand}>
            {hasLogo ? (
              <View style={styles.mark}>
                <BrandLogo variant="icon" height={48} />
              </View>
            ) : null}
            <AppText variant="display" weight="600" style={styles.center}>
              {title}
            </AppText>
            {subtitle ? (
              <AppText variant="body" tone="tertiary" style={styles.center}>
                {subtitle}
              </AppText>
            ) : null}
          </View>
          {children}
        </ScrollView>
      </KeyboardAvoider>
    </Screen>
  );
};

/** "Already have an account? Sign in" — a line of text with one link in it. */
export const AuthLink = ({ lead, label, onPress }: { lead?: string; label: string; onPress: () => void }): React.JSX.Element => (
  <View style={styles.linkRow}>
    {lead ? (
      <AppText variant="label" tone="tertiary">
        {lead}
      </AppText>
    ) : null}
    <Pressable onPress={onPress} hitSlop={8} accessibilityRole="link">
      <AppText variant="label" tone="accent" weight="600">
        {label}
      </AppText>
    </Pressable>
  </View>
);

/** The inline refusal under a field (the web's FieldError). */
export const FieldError = ({ message }: { message: string | null | undefined }): React.JSX.Element | null =>
  message ? (
    <AppText variant="micro" tone="down" weight="600" accessibilityRole="alert">
      {message}
    </AppText>
  ) : null;

/* ── Password ─────────────────────────────────────────────────────────── */

/** A password with Show / Hide — the web's PasswordInput. */
export const PasswordField = memo(function PasswordField({
  label,
  value,
  onChange,
  onBlur,
  placeholder = '••••••••',
  error,
  autoFocus = false,
  newPassword = false,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  onBlur?: () => void;
  placeholder?: string;
  error?: string | null;
  autoFocus?: boolean;
  /** A password being chosen (offers the OS's strong-password suggestion), not one being typed back. */
  newPassword?: boolean;
}) {
  const { colors } = useTheme();
  const [shown, setShown] = useState(false);
  return (
    <View style={styles.field}>
      <AppText variant="micro" tone="tertiary" uppercase>
        {label}
      </AppText>
      <View style={[styles.inputWrapper, { borderColor: error ? colors.down : colors.border, backgroundColor: colors.surface }]}>
        <TextInput
          value={value}
          onChangeText={(v) => onChange(v.slice(0, 128))}
          onBlur={onBlur}
          placeholder={placeholder}
          placeholderTextColor={colors.textTertiary}
          secureTextEntry={!shown}
          autoCapitalize="none"
          autoCorrect={false}
          autoFocus={autoFocus}
          autoComplete={newPassword ? 'new-password' : 'current-password'}
          textContentType={newPassword ? 'newPassword' : 'password'}
          style={[styles.input, { color: colors.text }]}
          accessibilityLabel={label}
        />
        <Pressable onPress={() => setShown((s) => !s)} hitSlop={10} accessibilityRole="button" accessibilityLabel={shown ? 'Hide password' : 'Show password'}>
          <AppText variant="caption" tone="accent" weight="600">
            {shown ? 'Hide' : 'Show'}
          </AppText>
        </Pressable>
      </View>
      <FieldError message={error} />
    </View>
  );
});

/** Register.jsx PasswordStrength: four bars and a word. */
export const PasswordStrength = ({ password }: { password: string }): React.JSX.Element => {
  const { colors } = useTheme();
  const { score, label } = passwordStrength(password);
  const tint = [colors.down, colors.down, colors.warning, colors.up, colors.up][score]!;
  return (
    <View style={styles.strength} accessibilityLabel={`Password strength: ${password ? PASSWORD_STRENGTH_LABELS[score] : 'empty'}`}>
      <View style={styles.bars}>
        {[0, 1, 2, 3].map((i) => (
          <View key={i} style={[styles.bar, { backgroundColor: i < score ? tint : colors.surfaceSunken }]} />
        ))}
      </View>
      <AppText variant="micro" tone="tertiary">
        {label}
      </AppText>
    </View>
  );
};

/** A live checklist of rules, ticked as they are met (ForgotPassword.jsx). */
export const RulesChecklist = ({ rules, value }: { rules: readonly { label: string; test: (p: string) => boolean }[]; value: string }): React.JSX.Element => (
  <View style={styles.rules}>
    {rules.map((r) => {
      const ok = r.test(value);
      return (
        <AppText key={r.label} variant="caption" tone={ok ? 'up' : 'tertiary'} accessibilityState={{ checked: ok }}>
          {`${ok ? '✓' : '•'}  ${r.label}`}
        </AppText>
      );
    })}
  </View>
);

/* ── Country ──────────────────────────────────────────────────────────── */

/** The Register page's country select, as a field that opens a searchable sheet. */
export const CountryField = ({
  value,
  onChange,
  error,
}: {
  value: string;
  onChange: (code: string) => void;
  error?: string | null;
}): React.JSX.Element => {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? COUNTRY_OPTIONS.filter((c) => c.name.toLowerCase().includes(q) || c.code.toLowerCase() === q) : COUNTRY_OPTIONS;
  }, [query]);

  return (
    <View style={styles.field}>
      <AppText variant="micro" tone="tertiary" uppercase>
        Country *
      </AppText>
      <Pressable
        onPress={() => setOpen(true)}
        style={[styles.inputWrapper, { borderColor: error ? colors.down : colors.border, backgroundColor: colors.surface }]}
        accessibilityRole="button"
        accessibilityLabel="Country"
        accessibilityValue={{ text: value ? countryName(value) : 'not chosen' }}
      >
        <AppText variant="body" tone={value ? 'default' : 'tertiary'} style={styles.flex}>
          {value ? countryName(value) : 'Select country…'}
        </AppText>
        <AppText variant="caption" tone="tertiary">
          ⌄
        </AppText>
      </Pressable>
      <FieldError message={error} />

      <Sheet
        visible={open}
        onClose={() => {
          setOpen(false);
          setQuery('');
        }}
        title="Country"
      >
        <SearchField value={query} onChange={setQuery} placeholder="Search country" />
        {list.map((c) => (
          <Pressable
            key={c.code}
            onPress={() => {
              onChange(c.code);
              setOpen(false);
              setQuery('');
            }}
            style={[styles.country, { borderBottomColor: colors.border }]}
            accessibilityRole="button"
            accessibilityState={{ selected: c.code === value }}
          >
            <AppText variant="label" weight={c.code === value ? '700' : '500'} tone={c.code === value ? 'accent' : 'default'} style={styles.flex}>
              {c.name}
            </AppText>
            <AppText variant="micro" tone="tertiary">
              {c.code}
            </AppText>
          </Pressable>
        ))}
      </Sheet>
    </View>
  );
};

/* ── Six-digit code ───────────────────────────────────────────────────── */

/**
 * The emailed reset code. One field rather than the web's six boxes: on a
 * phone that is what paste and the keyboard's one-time-code suggestion fill
 * in a single step. Six digits submit on their own, as on the web.
 */
export const CodeField = ({
  value,
  onChange,
  onComplete,
  disabled = false,
}: {
  value: string;
  onChange: (v: string) => void;
  onComplete: (code: string) => void;
  disabled?: boolean;
}): React.JSX.Element => {
  const { colors } = useTheme();
  return (
    <TextInput
      value={value}
      onChangeText={(raw) => {
        const digits = raw.replace(/\D/g, '').slice(0, 6);
        onChange(digits);
        if (digits.length === 6 && digits !== value) onComplete(digits);
      }}
      editable={!disabled}
      keyboardType="number-pad"
      autoComplete="one-time-code"
      textContentType="oneTimeCode"
      autoFocus
      maxLength={6}
      placeholder="000000"
      placeholderTextColor={colors.textTertiary}
      style={[styles.code, { color: colors.text, borderColor: colors.border, backgroundColor: colors.surface }]}
      accessibilityLabel="Verification code"
    />
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1 },
  center: { textAlign: 'center' },
  backRow: { paddingHorizontal: spacing.sm, paddingTop: spacing.xs },
  shell: { flexGrow: 1, justifyContent: 'center', padding: spacing.xxl, gap: spacing.xl },
  brand: { alignItems: 'center', gap: spacing.sm },
  mark: { marginBottom: spacing.md },
  linkRow: { flexDirection: 'row', justifyContent: 'center', flexWrap: 'wrap', gap: spacing.xs },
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
  input: { flex: 1, fontSize: fontSize.medium, padding: 0 },
  strength: { gap: spacing.xs },
  bars: { flexDirection: 'row', gap: spacing.xs },
  bar: { flex: 1, height: 4, borderRadius: 2 },
  rules: { gap: 2 },
  country: { flexDirection: 'row', alignItems: 'center', paddingVertical: spacing.md, borderBottomWidth: StyleSheet.hairlineWidth },
  code: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    paddingVertical: spacing.md,
    textAlign: 'center',
    fontSize: 26,
    letterSpacing: 12,
    fontVariant: ['tabular-nums'],
  },
});
