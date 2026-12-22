import * as Clipboard from 'expo-clipboard';
import React, { useCallback, useMemo } from 'react';
import { Platform, ScrollView, Share, StyleSheet, View } from 'react-native';

import { Button } from '@/components/common/Button';
import { Banner } from '@/components/common/Feedback';
import { SectionTitle } from '@/components/common/Screen';
import { AppText } from '@/components/common/Text';
import { radius, spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import { useToastStore } from '@/store/toastStore';
import type { ClientCredentials } from '@/types/manager';
import { credentialsMessage } from '@/utils/welcomeMessage';

const MONO = Platform.select({ ios: 'Menlo', default: 'monospace' });

interface Props {
  credentials: ClientCredentials;
  mode: 'create' | 'reset';
  /** "Broker (Server)". */
  brand: string;
  /** The admin's app link, or null (the message then says to ask the manager). */
  downloadUrl: string | null;
  onDone: () => void;
}

/**
 * The credentials the server returned, and the welcome message built from
 * them — the result half of the web's NewClientModal: Login ID, Password,
 * Account and Server tiles, the message, Share and Copy.
 *
 * Share opens the phone's own share sheet (WhatsApp, SMS, email…) where the
 * web offers a wa.me link; Copy puts the whole message on the clipboard.
 * The password is on screen only here and only now: leaving this screen is
 * the last anyone sees it.
 */
export const CredentialsResult = ({ credentials, mode, brand, downloadUrl, onDone }: Props): React.JSX.Element => {
  const { colors } = useTheme();
  const showToast = useToastStore((s) => s.show);

  const message = useMemo(
    () => credentialsMessage(credentials, mode, brand, downloadUrl),
    [brand, credentials, downloadUrl, mode],
  );

  const share = useCallback(async (): Promise<void> => {
    try {
      await Share.share({ title: 'Welcome message', message });
    } catch {
      showToast({ tone: 'down', title: 'Could not open sharing', message: 'Copy the message and paste it instead.' });
    }
  }, [message, showToast]);

  const copy = useCallback((): void => {
    void Clipboard.setStringAsync(message).then(
      () => showToast({ tone: 'default', title: 'Welcome message copied' }),
      () => showToast({ tone: 'down', title: 'Copy failed — select the text and copy it' }),
    );
  }, [message, showToast]);

  const tiles: readonly { label: string; value: string; mono?: boolean }[] = [
    { label: 'Login ID', value: credentials.loginId, mono: true },
    { label: 'Password', value: credentials.password, mono: true },
    { label: 'Account', value: credentials.accountNumber ?? '—', mono: true },
    { label: 'Server', value: brand },
  ];

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Banner
        tone="info"
        message={
          mode === 'reset'
            ? 'Password reset. The client is signed out everywhere and signs in with this one. It is shown only now — share or copy it before you leave.'
            : 'Client created. The password is shown only now — share or copy the message before you leave.'
        }
      />

      <View style={styles.tiles}>
        {tiles.map((t) => (
          <View key={t.label} style={[styles.tile, { backgroundColor: colors.surfaceAlt, borderColor: colors.border }]}>
            <AppText variant="micro" tone="tertiary" uppercase>
              {t.label}
            </AppText>
            <AppText
              variant="label"
              weight="700"
              selectable
              numberOfLines={1}
              style={t.mono ? styles.mono : null}
            >
              {t.value}
            </AppText>
          </View>
        ))}
      </View>

      <SectionTitle>Welcome message</SectionTitle>
      <View style={[styles.message, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        <AppText variant="caption" selectable style={styles.messageText}>
          {message}
        </AppText>
      </View>

      <View style={styles.actions}>
        <Button label="Share" onPress={() => void share()} fullWidth />
        <Button label="Copy message" variant="secondary" onPress={copy} fullWidth />
        <Button label="Done" variant="ghost" onPress={onDone} fullWidth />
      </View>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  content: { padding: spacing.md, gap: spacing.sm, paddingBottom: spacing.xxl },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.sm },
  tile: {
    flexGrow: 1,
    flexBasis: '45%',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    padding: spacing.md,
    gap: 2,
  },
  mono: { fontFamily: MONO },
  message: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, padding: spacing.md },
  messageText: { fontFamily: MONO, lineHeight: 18 },
  actions: { gap: spacing.sm, marginTop: spacing.md },
});
