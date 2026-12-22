import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { AuthLink, AuthShell, CountryField, PasswordField, PasswordStrength } from '@/components/auth/AuthFields';
import { Button } from '@/components/common/Button';
import { TextField } from '@/components/common/Controls';
import { Banner } from '@/components/common/Feedback';
import { spacing } from '@/constants/theme';
import type { AuthStackParamList } from '@/navigation/types';
import { useAuthStore } from '@/store/authStore';
import { useToastStore } from '@/store/toastStore';
import type { NormalisedError } from '@/types/api';
import {
  registerRefusalField,
  sanitize,
  serialiseRegister,
  v,
  validateRegister,
  type RegisterField,
  type RegisterForm,
} from '@/utils/authForms';

type Props = NativeStackScreenProps<AuthStackParamList, 'Register'>;

const ALL_TOUCHED: Record<RegisterField, boolean> = {
  email: true, password: true, firstName: true, lastName: true, phone: true, country: true,
};

/** One field's rule, as Register.jsx's onBlur runs it. */
const check = (field: RegisterField, value: string): string | null => {
  switch (field) {
    case 'password':
      return v.password(value, { strict: true });
    case 'email':
      return v.email(value);
    case 'firstName':
      return v.firstName(value);
    case 'lastName':
      return v.lastName(value);
    case 'phone':
      return v.phone(value);
    case 'country':
      return v.country(value);
  }
};

/**
 * Create an account.
 *
 * The same fields, rules and sanitisers (utils/authForms), errors shown once
 * a field has been left, every error at once on submit. A refusal from the
 * server lands on the field it is about: a taken email or phone. Success
 * signs the trader straight in.
 *
 * No referral code: the Partner / IB program is switched off, so a
 * `register?ref=CODE` link opens this screen and the code is ignored.
 *
 * ── THE SUCCESS MESSAGE ───────────────────────────────────────────────
 * The server creates a REAL Standard account with a zero balance
 * (authController.register), so the success message says that — never "a
 * demo account with $10,000".
 * ──────────────────────────────────────────────────────────────────────
 */
export const RegisterScreen = ({ navigation }: Props): React.JSX.Element => {
  const register = useAuthStore((s) => s.register);
  const showToast = useToastStore((s) => s.show);

  const [form, setForm] = useState<RegisterForm>({
    email: '', password: '', firstName: '', lastName: '', phone: '', country: '',
  });
  const [errors, setErrors] = useState<Partial<Record<RegisterField, string | null>>>({});
  const [touched, setTouched] = useState<Partial<Record<RegisterField, boolean>>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const update = (field: RegisterField, clean?: (s: string) => string) => (raw: string): void => {
    const next = clean ? clean(raw) : raw;
    setForm((f) => ({ ...f, [field]: next }));
    // Once shown, an error clears as soon as the value is right.
    if (touched[field]) setErrors((e) => ({ ...e, [field]: check(field, next) }));
  };

  const blur = (field: RegisterField) => (): void => {
    setTouched((t) => ({ ...t, [field]: true }));
    setErrors((e) => ({ ...e, [field]: check(field, form[field]) }));
  };

  const shown = (field: RegisterField): string | null => (touched[field] && errors[field]) || null;

  const submit = async (): Promise<void> => {
    if (loading) return;
    setTouched(ALL_TOUCHED);
    const refusals = validateRegister(form);
    setErrors(refusals);
    if (Object.keys(refusals).length) {
      setFailure('Please fix the highlighted fields');
      return;
    }
    setFailure(null);
    setLoading(true);
    const body = serialiseRegister(form);
    try {
      await register(body);
      // Shown once the app opens — the toast host lives in the signed-in shell.
      showToast({
        tone: 'accent',
        title: 'Account created',
        message: `Your Standard account is ready — deposit to start trading. We've sent a verification link to ${body.email}.`,
      });
    } catch (err) {
      const e = err as NormalisedError;
      const onField = registerRefusalField(e.code, e.message);
      if (onField) {
        setErrors((x) => ({ ...x, [onField.field]: onField.message }));
        setTouched((t) => ({ ...t, [onField.field]: true }));
      }
      setFailure(e.message);
      setLoading(false);
    }
  };

  return (
    <AuthShell title="Create account" subtitle="Create your trading account" onBack={navigation.goBack}>
      {failure ? <Banner tone="danger" message={failure} /> : null}

      <View style={styles.form}>
        <View style={styles.row}>
          <View style={styles.flex}>
            <TextField label="First name *" value={form.firstName} onChange={update('firstName', sanitize.name)} autoCapitalize="words" onBlur={blur('firstName')} error={shown('firstName')} />
          </View>
          <View style={styles.flex}>
            <TextField label="Last name" value={form.lastName} onChange={update('lastName', sanitize.name)} autoCapitalize="words" onBlur={blur('lastName')} error={shown('lastName')} />
          </View>
        </View>

        <TextField
          label="Email *"
          value={form.email}
          onChange={update('email', sanitize.email)}
          placeholder="you@example.com"
          keyboardType="email-address"
          onBlur={blur('email')}
          error={shown('email')}
        />
        <TextField
          label="Phone"
          value={form.phone}
          onChange={update('phone', sanitize.phone)}
          placeholder="+91 …"
          keyboardType="phone-pad"
          onBlur={blur('phone')}
          error={shown('phone')}
        />
        <CountryField
          value={form.country}
          onChange={(code) => {
            update('country')(code);
            setTouched((t) => ({ ...t, country: true }));
            setErrors((e) => ({ ...e, country: v.country(code) }));
          }}
          error={shown('country')}
        />
        <View style={styles.group}>
          <PasswordField
            label="Password *"
            value={form.password}
            onChange={update('password')}
            onBlur={blur('password')}
            error={shown('password')}
            newPassword
          />
          <PasswordStrength password={form.password} />
        </View>

        <Button label={loading ? 'Creating…' : 'Create Account'} onPress={() => void submit()} loading={loading} fullWidth size="lg" />
      </View>

      <AuthLink lead="Already have an account?" label="Sign in" onPress={() => navigation.navigate('Login')} />
    </AuthShell>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  form: { gap: spacing.lg },
  row: { flexDirection: 'row', gap: spacing.md },
  group: { gap: spacing.sm },
});
