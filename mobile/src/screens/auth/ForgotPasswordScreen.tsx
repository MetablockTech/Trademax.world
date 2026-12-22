import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { authApi } from '@/api/auth.api';
import { AuthLink, AuthShell, CodeField, FieldError, PasswordField, RulesChecklist } from '@/components/auth/AuthFields';
import { Button } from '@/components/common/Button';
import { TextField } from '@/components/common/Controls';
import { Banner } from '@/components/common/Feedback';
import { AppText } from '@/components/common/Text';
import { spacing } from '@/constants/theme';
import type { AuthStackParamList } from '@/navigation/types';
import type { NormalisedError } from '@/types/api';
import { RESEND_COOLDOWN_SEC, resetMustRestart, sanitize, v } from '@/utils/authForms';
import { PASSWORD_RULES, passwordRulesPass } from '@/utils/profile';

type Props = NativeStackScreenProps<AuthStackParamList, 'ForgotPassword'>;

type Step = 'email' | 'otp' | 'password' | 'done';

const STEPS: readonly { key: Exclude<Step, 'done'>; label: string }[] = [
  { key: 'email', label: 'Email' },
  { key: 'otp', label: 'Code' },
  { key: 'password', label: 'New password' },
];

/**
 * Forgot password — the emailed-code reset in three steps:
 *   1. email    → a 6-digit code is emailed (the answer is the same whether or
 *                 not the account exists — no enumeration)
 *   2. code     → a short-lived reset ticket
 *   3. password → set with the ticket, against the server's full policy
 * then back to sign-in. A ticket that expired sends the trader back to step 1.
 */
export const ForgotPasswordScreen = ({ navigation, route }: Props): React.JSX.Element => {
  const [step, setStep] = useState<Step>('email');
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const [email, setEmail] = useState(sanitize.email(route.params?.email ?? ''));
  const [emailError, setEmailError] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const [resetToken, setResetToken] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');

  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  const run = async (work: () => Promise<void>): Promise<void> => {
    setLoading(true);
    setFailure(null);
    try {
      await work();
    } catch (err) {
      setFailure((err as NormalisedError).message);
    } finally {
      setLoading(false);
    }
  };

  const sendCode = (): Promise<void> =>
    run(async () => {
      const refusal = v.email(email);
      setEmailError(refusal);
      if (refusal) return;
      setNotice(await authApi.forgotPassword(email));
      setCode('');
      setStep('otp');
      setCooldown(RESEND_COOLDOWN_SEC);
    });

  const resend = (): Promise<void> =>
    run(async () => {
      if (cooldown > 0) return;
      await authApi.forgotPassword(email);
      setCode('');
      setCooldown(RESEND_COOLDOWN_SEC);
      setNotice('A new code has been sent.');
    });

  const verify = (otp: string): Promise<void> =>
    run(async () => {
      if (otp.length !== 6) return;
      try {
        setResetToken(await authApi.verifyResetOtp(email, otp));
        setNotice(null);
        setStep('password');
      } catch (err) {
        // A wrong code is cleared so the next try starts clean, as on the web.
        setCode('');
        throw err;
      }
    });

  const rulesOk = passwordRulesPass(password);
  const matches = !!password && password === confirm;

  const setNewPassword = (): Promise<void> =>
    run(async () => {
      if (!rulesOk) throw new Error('Password does not meet all requirements.');
      if (!matches) throw new Error('Passwords do not match.');
      try {
        setNotice(await authApi.resetPasswordWithOtp(resetToken, password));
        setPassword('');
        setConfirm('');
        setStep('done');
      } catch (err) {
        if (resetMustRestart((err as NormalisedError).code)) {
          setStep('email');
          setCode('');
          setResetToken('');
        }
        throw err;
      }
    });

  const toLogin = (): void => navigation.navigate('Login');

  return (
    <AuthShell
      title={step === 'done' ? 'Password updated' : step === 'password' ? 'Set a new password' : step === 'otp' ? 'Enter the code' : 'Forgot password?'}
      subtitle={
        step === 'email'
          ? "Enter your registered email and we'll send you a 6-digit verification code."
          : step === 'otp'
            ? `If an account exists, a 6-digit code was sent to ${email}. It expires in 10 minutes.`
            : step === 'password'
              ? "Choose a strong password you haven't used before."
              : 'Sign in with your new password.'
      }
      onBack={navigation.goBack}
    >
      {step !== 'done' ? <Stepper step={step} /> : null}
      {failure ? <Banner tone="danger" message={failure} /> : null}
      {notice && step !== 'done' ? <Banner tone="info" message={notice} /> : null}

      {step === 'email' ? (
        <View style={styles.form}>
          <TextField
            label="Email"
            value={email}
            onChange={(t) => {
              setEmail(sanitize.email(t));
              setEmailError(null);
            }}
            placeholder="you@example.com"
            keyboardType="email-address"
            autoFocus
            error={emailError}
          />
          <Button label={loading ? 'Sending…' : 'Send code'} onPress={() => void sendCode()} loading={loading} fullWidth size="lg" />
        </View>
      ) : null}

      {step === 'otp' ? (
        <View style={styles.form}>
          <CodeField value={code} onChange={setCode} onComplete={(c) => void verify(c)} disabled={loading} />
          <View style={styles.resend}>
            <AppText variant="label" tone="tertiary">
              Didn&apos;t get it?
            </AppText>
            {cooldown > 0 ? (
              <AppText variant="label" tone="tertiary" numeric>
                {`Resend in ${cooldown}s`}
              </AppText>
            ) : (
              <Pressable onPress={() => void resend()} disabled={loading} hitSlop={8} accessibilityRole="button">
                <AppText variant="label" tone="accent" weight="600">
                  Resend code
                </AppText>
              </Pressable>
            )}
          </View>
          <Button
            label={loading ? 'Verifying…' : 'Verify code'}
            onPress={() => void verify(code)}
            loading={loading}
            disabled={code.length !== 6}
            fullWidth
            size="lg"
          />
          <AuthLink
            label="← Change email"
            onPress={() => {
              setStep('email');
              setCode('');
              setNotice(null);
            }}
          />
        </View>
      ) : null}

      {step === 'password' ? (
        <View style={styles.form}>
          <PasswordField label="New password" value={password} onChange={setPassword} placeholder="New password" autoFocus newPassword />
          <RulesChecklist rules={PASSWORD_RULES} value={password} />
          <View style={styles.group}>
            <PasswordField label="Confirm password" value={confirm} onChange={setConfirm} placeholder="Re-enter password" newPassword />
            <FieldError message={confirm && !matches ? 'Passwords do not match' : null} />
          </View>
          <Button
            label={loading ? 'Updating…' : 'Update password'}
            onPress={() => void setNewPassword()}
            loading={loading}
            disabled={!rulesOk || !matches}
            fullWidth
            size="lg"
          />
        </View>
      ) : null}

      {step === 'done' ? (
        <View style={styles.form}>
          {notice ? <Banner tone="info" message={notice} /> : null}
          <Button label="Go to sign in" onPress={toLogin} fullWidth size="lg" />
        </View>
      ) : (
        <AuthLink label="Back to sign in" onPress={toLogin} />
      )}
    </AuthShell>
  );
};

/** Email → Code → New password, the current step lit. */
const Stepper = ({ step }: { step: Exclude<Step, 'done'> }): React.JSX.Element => {
  const at = STEPS.findIndex((s) => s.key === step);
  return (
    <View style={styles.stepper} accessibilityLabel={`Step ${at + 1} of ${STEPS.length}`}>
      {STEPS.map((s, i) => (
        <AppText key={s.key} variant="caption" weight={i === at ? '700' : '500'} tone={i < at ? 'up' : i === at ? 'accent' : 'tertiary'}>
          {`${i < at ? '✓' : i + 1}. ${s.label}`}
        </AppText>
      ))}
    </View>
  );
};

const styles = StyleSheet.create({
  form: { gap: spacing.lg },
  group: { gap: spacing.xs },
  resend: { flexDirection: 'row', justifyContent: 'center', gap: spacing.xs },
  stepper: { flexDirection: 'row', justifyContent: 'center', gap: spacing.lg, flexWrap: 'wrap' },
});
