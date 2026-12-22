import * as Clipboard from 'expo-clipboard';
import React, { useState } from 'react';
import { Image, Linking, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { authApi } from '@/api/auth.api';
import { Button } from '@/components/common/Button';
import { TextField } from '@/components/common/Controls';
import { Banner } from '@/components/common/Feedback';
import { KeyboardAvoider } from '@/components/common/KeyboardAvoider';
import { Card, SectionTitle } from '@/components/common/Screen';
import { AppText } from '@/components/common/Text';
import { radius, spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import { secureStorage } from '@/services/secureStorage';
import { useAuthStore } from '@/store/authStore';
import { useToastStore } from '@/store/toastStore';
import { displayEmail, loginIdOf } from '@/utils/accountIdentity';
import { isNormalisedError, normaliseError } from '@/utils/errors';
import { PASSWORD_MAX, PASSWORD_RULES, changePasswordError, otpauthUri, sanitizeTotp } from '@/utils/profile';

/**
 * Profile → Security — Profile.jsx SecurityTab: change the password, and
 * turn two-factor authentication on or off.
 *
 * ── TWO THINGS A PHONE NEEDS THAT THE WEB DOES NOT ─────────────────────
 * - The password change sends THIS device's refresh token, so the server
 *   keeps this session and signs out every other one.
 * - A phone cannot scan its own screen. Next to the QR (for a second device)
 *   the secret is offered to an authenticator app on this phone directly,
 *   and can be copied to type in by hand.
 * Turning 2FA off asks for the current code in the form, not in a browser
 * prompt.
 * ──────────────────────────────────────────────────────────────────────
 */
export const SecurityView = (): React.JSX.Element => {
  const { colors } = useTheme();
  const user = useAuthStore((s) => s.user);
  const refreshUser = useAuthStore((s) => s.restore);
  const showToast = useToastStore((s) => s.show);

  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [changing, setChanging] = useState(false);

  const [setup, setSetup] = useState<{ secret: string; qrDataUrl: string } | null>(null);
  const [code, setCode] = useState('');
  const [busy2fa, setBusy2fa] = useState(false);
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null);

  const fail = (title: string, err: unknown, context: string): void => {
    const e = isNormalisedError(err) ? err : normaliseError(err, context);
    showToast({ tone: 'down', title, message: e.message });
  };

  const changePassword = async (): Promise<void> => {
    const refusal = changePasswordError(current, next, confirm);
    if (refusal) {
      showToast({ tone: 'down', title: refusal });
      return;
    }
    setChanging(true);
    try {
      const tokens = await secureStorage.getTokens();
      const message = await authApi.changePassword(current, next, tokens?.refreshToken ?? null);
      showToast({ tone: 'accent', title: message });
      setCurrent('');
      setNext('');
      setConfirm('');
    } catch (err) {
      fail('Password not changed', err, 'auth.changePassword');
    } finally {
      setChanging(false);
    }
  };

  const startSetup = async (): Promise<void> => {
    setBusy2fa(true);
    try {
      setSetup(await authApi.setup2fa());
      setCode('');
    } catch (err) {
      fail('Could not start 2FA setup', err, 'auth.setup2fa');
    } finally {
      setBusy2fa(false);
    }
  };

  const enable = async (): Promise<void> => {
    if (code.length !== 6) {
      showToast({ tone: 'down', title: 'Enter the 6-digit code' });
      return;
    }
    setBusy2fa(true);
    try {
      const result = await authApi.enable2fa(code);
      setBackupCodes(result.backupCodes);
      setSetup(null);
      setCode('');
      showToast({ tone: 'accent', title: '2FA enabled. Save your backup codes!' });
      await refreshUser();
    } catch (err) {
      fail('2FA not enabled', err, 'auth.enable2fa');
    } finally {
      setBusy2fa(false);
    }
  };

  const disable = async (): Promise<void> => {
    if (code.length !== 6) {
      showToast({ tone: 'down', title: 'Enter your current 6-digit 2FA code to disable' });
      return;
    }
    setBusy2fa(true);
    try {
      await authApi.disable2fa(code);
      setCode('');
      showToast({ tone: 'accent', title: '2FA disabled' });
      await refreshUser();
    } catch (err) {
      fail('2FA not disabled', err, 'auth.disable2fa');
    } finally {
      setBusy2fa(false);
    }
  };

  const copy = (text: string, what: string): void => {
    void Clipboard.setStringAsync(text).then(() => showToast({ tone: 'default', title: `${what} copied` }));
  };

  const mismatch = !!confirm && next !== confirm;
  const enabled = !!user?.twoFactorEnabled;

  return (
    <KeyboardAvoider style={styles.flex}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <SectionTitle>Password</SectionTitle>
        <Card style={styles.card}>
          <TextField label="Current password" value={current} onChange={setCurrent} secure placeholder="Current password" autoCapitalize="none" />
          <TextField
            label="New password"
            value={next}
            onChange={(v) => setNext(v.slice(0, PASSWORD_MAX))}
            secure
            placeholder="New password"
            autoCapitalize="none"
          />
          <View style={styles.rules}>
            {PASSWORD_RULES.map((r) => {
              const ok = r.test(next);
              return (
                <AppText key={r.label} variant="caption" style={{ color: ok ? colors.up : colors.textTertiary }}>
                  {`${ok ? '✓' : '○'} ${r.label}`}
                </AppText>
              );
            })}
          </View>
          <TextField
            label="Confirm new password"
            value={confirm}
            onChange={setConfirm}
            secure
            placeholder="Re-enter new password"
            autoCapitalize="none"
            error={mismatch ? 'Passwords do not match' : null}
          />
          <Button label="Change password" onPress={() => void changePassword()} loading={changing} disabled={changing} />
        </Card>

        <SectionTitle>Two-factor authentication</SectionTitle>
        <Card style={styles.card}>
          <AppText variant="body" tone="secondary">
            Add an extra layer of security with an authenticator app.
          </AppText>
          <AppText variant="label" weight="700" style={{ color: enabled ? colors.up : colors.textTertiary }}>
            {enabled ? 'Enabled' : 'Not enabled'}
          </AppText>

          {backupCodes && backupCodes.length > 0 ? (
            <View style={[styles.backup, { borderColor: colors.warning, backgroundColor: colors.warningSoft }]}>
              <AppText variant="label" weight="700">
                Save these backup codes
              </AppText>
              <AppText variant="caption" tone="secondary">
                Each one signs you in once if you lose your phone. They are shown only now.
              </AppText>
              <AppText variant="body" numeric weight="600">
                {backupCodes.join('\n')}
              </AppText>
              <View style={styles.row}>
                <Button label="Copy codes" variant="secondary" size="sm" onPress={() => copy(backupCodes.join('\n'), 'Backup codes')} />
                <Button label="I've saved them" variant="ghost" size="sm" onPress={() => setBackupCodes(null)} />
              </View>
            </View>
          ) : null}

          {enabled ? (
            <>
              <TextField
                label="Current 6-digit code"
                value={code}
                onChange={(v) => setCode(sanitizeTotp(v))}
                keyboardType="number-pad"
                placeholder="123456"
              />
              <Button label="Disable 2FA" variant="danger" onPress={() => void disable()} loading={busy2fa} disabled={busy2fa} />
            </>
          ) : setup ? (
            <>
              <AppText variant="body" tone="secondary">
                Scan this with your authenticator app on another device — or open it in an authenticator on this phone.
              </AppText>
              {setup.qrDataUrl ? (
                <View style={styles.qrWrap}>
                  <Image source={{ uri: setup.qrDataUrl }} style={styles.qr} accessibilityLabel="2FA QR code" />
                </View>
              ) : null}
              <Button
                label="Open in authenticator app"
                variant="secondary"
                onPress={() =>
                  void Linking.openURL(otpauthUri(displayEmail(user?.email) ?? loginIdOf(user) ?? '', setup.secret)).catch(() =>
                    showToast({ tone: 'warning', title: 'No authenticator app found', message: 'Copy the key and add it by hand.' }),
                  )
                }
              />
              <Pressable accessibilityRole="button" onPress={() => copy(setup.secret, 'Key')} style={[styles.secret, { borderColor: colors.border }]}>
                <AppText variant="caption" tone="tertiary">
                  Or enter this key by hand (tap to copy)
                </AppText>
                <AppText variant="label" numeric weight="700" selectable>
                  {setup.secret}
                </AppText>
              </Pressable>
              <TextField
                label="6-digit code from the app"
                value={code}
                onChange={(v) => setCode(sanitizeTotp(v))}
                keyboardType="number-pad"
                placeholder="123456"
              />
              <View style={styles.row}>
                <View style={styles.flex}>
                  <Button label="Cancel" variant="secondary" fullWidth onPress={() => setSetup(null)} disabled={busy2fa} />
                </View>
                <View style={styles.flex}>
                  <Button label="Enable 2FA" fullWidth onPress={() => void enable()} loading={busy2fa} disabled={busy2fa} />
                </View>
              </View>
            </>
          ) : (
            <Button label="Set up 2FA" onPress={() => void startSetup()} loading={busy2fa} disabled={busy2fa} />
          )}
          {!enabled && !setup ? (
            <Banner tone="info" message="With 2FA on, signing in also asks for the code your authenticator shows." />
          ) : null}
        </Card>
      </ScrollView>
    </KeyboardAvoider>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  content: { padding: spacing.md, gap: spacing.sm, paddingBottom: spacing.xxl },
  card: { gap: spacing.md },
  rules: { gap: 2 },
  row: { flexDirection: 'row', gap: spacing.md },
  backup: { borderWidth: 1, borderRadius: radius.md, padding: spacing.md, gap: spacing.sm },
  qrWrap: { alignItems: 'center' },
  qr: { width: 200, height: 200, backgroundColor: '#FFFFFF', borderRadius: radius.md },
  secret: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, padding: spacing.md, gap: 2 },
});
