import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { AuthLink, AuthShell, PasswordField } from '@/components/auth/AuthFields';
import { Button } from '@/components/common/Button';
import { TextField } from '@/components/common/Controls';
import { Banner } from '@/components/common/Feedback';
import { AppText } from '@/components/common/Text';
import { ENV } from '@/constants/env';
import { radius, spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import type { AuthStackParamList } from '@/navigation/types';
import { useAuthStore } from '@/store/authStore';
import { selectBrand, useSiteContentStore } from '@/store/siteContentStore';
import { needsTwoFactor, sanitize, validateLogin, type TwoFactorMode } from '@/utils/authForms';

type Props = NativeStackScreenProps<AuthStackParamList, 'Login'>;

/**
 * Sign in.
 *
 * Credentials are never held longer than the submit, and the tokens that
 * come back go straight to the Keychain via the auth store — nothing
 * about this screen writes to AsyncStorage (spec 21).
 *
 * Two-factor follows the server: the code field appears when it answers
 * `2FA_REQUIRED` (not on a guess at its wording), takes the authenticator
 * code or a backup code, and is sent as `twoFactorCode` — the name the
 * server reads.
 */
export const LoginScreen = ({ navigation }: Props): React.JSX.Element => {
  const { colors } = useTheme();

  const login = useAuthStore((s) => s.login);
  const submitting = useAuthStore((s) => s.submitting);
  const error = useAuthStore((s) => s.error);
  const clearError = useAuthStore((s) => s.clearError);
  const status = useAuthStore((s) => s.status);
  const brand = useSiteContentStore(selectBrand);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [twoFactorCode, setTwoFactorCode] = useState('');
  const [show2FA, setShow2FA] = useState(false);
  const [mode, setMode] = useState<TwoFactorMode>('totp');
  const [showRecovery, setShowRecovery] = useState(false);
  const [checked, setChecked] = useState(false);

  const refusals = validateLogin({ email, password, twoFactorCode, show2FA, mode });

  const handleSubmit = useCallback(async () => {
    setChecked(true);
    if (submitting || Object.keys(refusals).length) return;
    clearError();
    const ok = await login({
      email: email.trim().toLowerCase(),
      password,
      ...(show2FA && twoFactorCode ? { twoFactorCode } : {}),
    });
    if (ok) {
      setPassword('');
      setTwoFactorCode('');
    } else if (needsTwoFactor(useAuthStore.getState().error?.code)) {
      setShow2FA(true);
    }
  }, [clearError, email, login, password, refusals, show2FA, submitting, twoFactorCode]);

  // The 2FA request is a prompt, not a failure — said in words, not as an error.
  const asking2FA = needsTwoFactor(error?.code);

  return (
    <AuthShell title={brand.name} subtitle="Sign in to your trading account">
      {status === 'expired' ? <Banner message="Your session expired. Please sign in again." /> : null}
      {error && !asking2FA ? <Banner message={error.message} tone="danger" /> : null}
      {asking2FA ? <Banner tone="info" message="Enter your 2FA code." /> : null}

      <View style={styles.form}>
        <TextField
          label="Email or Login ID"
          value={email}
          onChange={(t) => setEmail(sanitize.email(t))}
          placeholder="you@example.com or Login ID"
          keyboardType="email-address"
          autoFocus
          error={checked ? refusals.email : null}
        />

        <View style={styles.group}>
          <PasswordField label="Password" value={password} onChange={setPassword} error={checked ? refusals.password : null} />
          <Pressable
            onPress={() => navigation.navigate('ForgotPassword', email ? { email } : undefined)}
            hitSlop={8}
            accessibilityRole="link"
            style={styles.forgot}
          >
            <AppText variant="caption" tone="accent" weight="600">
              Forgot password?
            </AppText>
          </Pressable>
        </View>

        {show2FA ? (
          <View style={styles.group}>
            <TextField
              label={mode === 'backup' ? 'Backup code' : 'Authenticator code'}
              value={twoFactorCode}
              onChange={(t) => setTwoFactorCode(mode === 'backup' ? sanitize.backupCode(t) : sanitize.totp(t))}
              placeholder={mode === 'backup' ? 'XXXX-XXXX' : '000000'}
              keyboardType={mode === 'backup' ? 'default' : 'number-pad'}
              autoCapitalize={mode === 'backup' ? 'characters' : 'none'}
              autoFocus
              error={checked ? refusals.twoFactor : null}
            />
            <AppText variant="micro" tone="tertiary">
              {mode === 'backup' ? 'Each backup code can only be used once.' : 'Open your authenticator app to get the code.'}
            </AppText>
            <Pressable onPress={() => setShowRecovery((r) => !r)} hitSlop={8} accessibilityRole="button">
              <AppText variant="caption" tone="accent" weight="600">
                {showRecovery ? 'Hide options' : 'Try another way'}
              </AppText>
            </Pressable>
            {showRecovery ? (
              <View style={[styles.recovery, { borderColor: colors.border, backgroundColor: colors.surface }]}>
                <Pressable
                  onPress={() => {
                    setMode((m) => (m === 'backup' ? 'totp' : 'backup'));
                    setTwoFactorCode('');
                  }}
                  accessibilityRole="button"
                >
                  <AppText variant="caption" weight="600">
                    {mode === 'backup' ? '• Use authenticator code instead' : '• Use a backup code'}
                  </AppText>
                </Pressable>
                <AppText variant="caption" tone="secondary">
                  • Lost access to your authenticator? Enter one of the 8 backup codes you saved when 2FA was enabled.
                </AppText>
                <AppText variant="caption" tone="secondary">
                  • Lost those too? Reset your password — this signs you out of all sessions. For a 2FA reset, contact support.
                </AppText>
              </View>
            ) : null}
          </View>
        ) : null}

        <Button
          label={submitting ? 'Signing in…' : 'Sign in'}
          onPress={() => void handleSubmit()}
          loading={submitting}
          fullWidth
          size="lg"
        />
      </View>

      <AuthLink lead="Don't have an account?" label="Create one" onPress={() => navigation.navigate('Register')} />

      <View style={styles.footer}>
        <AppText variant="micro" tone="tertiary" style={styles.centered}>
          Connecting to {hostOf(ENV.apiBaseUrl)}
        </AppText>
        {ENV.enableMockFeed ? (
          <AppText variant="micro" tone="warning" style={styles.centered} weight="600">
            Development build — prices are simulated
          </AppText>
        ) : null}
      </View>
    </AuthShell>
  );
};

const hostOf = (url: string): string => {
  const match = /^[a-z]+:\/\/([^/]+)/i.exec(url);
  return match?.[1] ?? url;
};

const styles = StyleSheet.create({
  form: { gap: spacing.lg },
  group: { gap: spacing.xs },
  forgot: { alignSelf: 'flex-end' },
  recovery: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, padding: spacing.md, gap: spacing.sm },
  footer: { gap: spacing.xs },
  centered: { textAlign: 'center' },
});
