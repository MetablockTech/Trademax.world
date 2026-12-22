import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { AuthLink, AuthShell, FieldError, PasswordField, RulesChecklist } from '@/components/auth/AuthFields';
import { Button } from '@/components/common/Button';
import { Banner } from '@/components/common/Feedback';
import { spacing } from '@/constants/theme';
import { useAuthStore } from '@/store/authStore';
import { useToastStore } from '@/store/toastStore';
import { isNormalisedError, normaliseError } from '@/utils/errors';
import { PASSWORD_RULES, firstPasswordChangeError, passwordRulesPass } from '@/utils/profile';

/**
 * "Set a new password" — shown INSTEAD of the app (trader terminal and
 * manager area alike) while the signed-in account carries
 * `mustChangePassword`: its password was issued by the desk (a Manager /
 * Admin opened the account or reset it), and the server refuses every call
 * but this change with 403 PASSWORD_CHANGE_REQUIRED.
 *
 * Current password (the one from the welcome message), the new one against
 * the server's policy (utils/profile PASSWORD_RULES), and a confirmation. On
 * success the auth store lifts the gate and RootNavigator mounts the app.
 * Signing out is the only other way off this screen.
 */
export const SetNewPasswordScreen = (): React.JSX.Element => {
  const changeInitialPassword = useAuthStore((s) => s.changeInitialPassword);
  const logout = useAuthStore((s) => s.logout);
  const email = useAuthStore((s) => s.user?.email ?? null);
  const loginId = useAuthStore((s) => s.user?.userUid ?? null);
  const showToast = useToastStore((s) => s.show);

  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [checked, setChecked] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [currentError, setCurrentError] = useState<string | null>(null);
  const [nextError, setNextError] = useState<string | null>(null);

  const refusal = firstPasswordChangeError(current, next, confirm);
  const matches = !!next && next === confirm;

  const submit = async (): Promise<void> => {
    setChecked(true);
    if (saving || refusal) return;
    setSaving(true);
    setFailure(null);
    setCurrentError(null);
    setNextError(null);
    try {
      await changeInitialPassword(current, next);
      showToast({ tone: 'accent', title: 'Password changed', message: 'Your new password is set.' });
    } catch (err) {
      const e = isNormalisedError(err) ? err : normaliseError(err, 'auth.changePassword');
      if (e.code === 'INVALID_CURRENT_PASSWORD') setCurrentError(e.message);
      else if (e.code === 'SAME_PASSWORD' || e.code === 'WEAK_PASSWORD') setNextError(e.message);
      else setFailure(e.message);
    } finally {
      setSaving(false);
    }
  };

  const who = loginId ?? (email && !/@desk\.invalid$/i.test(email) ? email : null);

  return (
    <AuthShell
      title="Set a new password"
      subtitle={`${who ? `Signed in as ${who}. ` : ''}The password you were given is temporary — choose your own to continue.`}
    >
      {failure ? <Banner tone="danger" message={failure} /> : null}
      <View style={styles.form}>
        <PasswordField
          label="Current password"
          value={current}
          onChange={(v) => {
            setCurrent(v);
            setCurrentError(null);
          }}
          placeholder="From your welcome message"
          error={currentError ?? (checked && !current ? 'Enter your current password' : null)}
          autoFocus
        />
        <View style={styles.group}>
          <PasswordField
            label="New password"
            value={next}
            onChange={(v) => {
              setNext(v);
              setNextError(null);
            }}
            error={nextError ?? (checked && next && current && next === current ? 'Choose a password different from the current one' : null)}
            newPassword
          />
          <RulesChecklist rules={PASSWORD_RULES} value={next} />
        </View>
        <View style={styles.group}>
          <PasswordField label="Confirm new password" value={confirm} onChange={setConfirm} newPassword />
          <FieldError message={confirm && !matches ? 'Passwords do not match' : null} />
        </View>
        {checked && refusal && !currentError && !nextError ? <FieldError message={refusal} /> : null}
        <Button
          label={saving ? 'Saving…' : 'Set password'}
          onPress={() => void submit()}
          loading={saving}
          disabled={saving || !passwordRulesPass(next) || !matches}
          fullWidth
          size="lg"
        />
      </View>
      <AuthLink lead="Not you?" label="Sign out" onPress={() => void logout()} />
    </AuthShell>
  );
};

const styles = StyleSheet.create({
  form: { gap: spacing.lg },
  group: { gap: spacing.xs },
});
