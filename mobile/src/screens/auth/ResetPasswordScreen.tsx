import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { authApi } from '@/api/auth.api';
import { AuthLink, AuthShell, FieldError, PasswordField, RulesChecklist } from '@/components/auth/AuthFields';
import { Button } from '@/components/common/Button';
import { Banner } from '@/components/common/Feedback';
import { spacing } from '@/constants/theme';
import type { AuthStackParamList } from '@/navigation/types';
import type { NormalisedError } from '@/types/api';
import { PASSWORD_RULES, passwordRulesPass } from '@/utils/profile';

type Props = NativeStackScreenProps<AuthStackParamList, 'ResetPassword'>;

/**
 * Reset by link — opened from an older
 * reset email (forexmt5://reset-password?token=…). Today's reset is the
 * emailed code (Forgot password); this keeps a link already in someone's
 * inbox working.
 *
 * ── THE FULL POLICY HERE TOO ──────────────────────────────────────────
 * The code reset and the Profile password change require the full policy
 * (upper, lower, number, symbol). A password set here with only 8 characters
 * would then fail the policy everywhere else, so the app asks for the full
 * policy on all three.
 * ──────────────────────────────────────────────────────────────────────
 */
export const ResetPasswordScreen = ({ navigation, route }: Props): React.JSX.Element => {
  const token = route.params?.token ?? '';
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const rulesOk = passwordRulesPass(password);
  const matches = !!password && password === confirm;

  const submit = async (): Promise<void> => {
    if (!rulesOk || !matches || loading) return;
    setLoading(true);
    setFailure(null);
    try {
      await authApi.confirmPasswordReset(token, password);
      setPassword('');
      setConfirm('');
      setDone(true);
    } catch (err) {
      setFailure((err as NormalisedError).message);
    } finally {
      setLoading(false);
    }
  };

  const toLogin = (): void => navigation.navigate('Login');

  if (!token) {
    return (
      <AuthShell
        title="Invalid reset link"
        subtitle="This link is missing a token or has expired. Reset links are valid for 30 minutes."
        onBack={navigation.goBack}
      >
        <Button label="Request a new code" onPress={() => navigation.navigate('ForgotPassword')} fullWidth size="lg" />
        <AuthLink label="Back to sign in" onPress={toLogin} />
      </AuthShell>
    );
  }

  if (done) {
    return (
      <AuthShell title="Password reset" subtitle="Please sign in with your new password.">
        <Button label="Go to sign in" onPress={toLogin} fullWidth size="lg" />
      </AuthShell>
    );
  }

  return (
    <AuthShell title="Set a new password" subtitle="Choose a strong password you haven't used before." onBack={navigation.goBack}>
      {failure ? <Banner tone="danger" message={failure} /> : null}
      <View style={styles.form}>
        <PasswordField label="New password" value={password} onChange={setPassword} autoFocus newPassword />
        <RulesChecklist rules={PASSWORD_RULES} value={password} />
        <View style={styles.group}>
          <PasswordField label="Confirm password" value={confirm} onChange={setConfirm} newPassword />
          <FieldError message={confirm && !matches ? 'Passwords do not match' : null} />
        </View>
        <Button
          label={loading ? 'Resetting…' : 'Reset password'}
          onPress={() => void submit()}
          loading={loading}
          disabled={!rulesOk || !matches}
          fullWidth
          size="lg"
        />
      </View>
      <AuthLink label="Back to sign in" onPress={toLogin} />
    </AuthShell>
  );
};

const styles = StyleSheet.create({
  form: { gap: spacing.lg },
  group: { gap: spacing.xs },
});
