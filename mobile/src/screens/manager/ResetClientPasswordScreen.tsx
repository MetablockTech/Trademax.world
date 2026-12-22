import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useRef, useState } from 'react';
import { ScrollView, StyleSheet } from 'react-native';

import { hierarchyApi, managerAccessOf } from '@/api/hierarchy.api';
import { Button, IconButton } from '@/components/common/Button';
import { TextField } from '@/components/common/Controls';
import { Banner } from '@/components/common/Feedback';
import { KeyboardAvoider } from '@/components/common/KeyboardAvoider';
import { BackIcon } from '@/components/common/MenuIcons';
import { Card, Header, Screen, ValueRow } from '@/components/common/Screen';
import { AppText } from '@/components/common/Text';
import { CredentialsResult } from '@/components/manager/CredentialsResult';
import { spacing } from '@/constants/theme';
import { useAppDownloadUrl } from '@/hooks/useAppDownloadUrl';
import type { ManagerStackParamList } from '@/navigation/types';
import { useMyUsersStore } from '@/store/myUsersStore';
import { selectBrand, useSiteContentStore } from '@/store/siteContentStore';
import { useToastStore } from '@/store/toastStore';
import type { ClientCredentials } from '@/types/manager';
import { isNormalisedError, normaliseError } from '@/utils/errors';
import { clientPasswordError, managerAccessMessage } from '@/utils/managerClients';

type Props = NativeStackScreenProps<ManagerStackParamList, 'ResetClientPassword'>;

/**
 * Reset password — the web's NewClientModal in mode 'reset': type a new
 * password or leave it blank for a generated one. The server signs the client
 * out everywhere and returns the password once; the screen then shows the
 * welcome message again (with no amount — a reset is not a funding) to send.
 */
export const ResetClientPasswordScreen = ({ navigation, route }: Props): React.JSX.Element => {
  const { userId, name, loginId } = route.params;
  const brand = useSiteContentStore(selectBrand).name;
  const downloadUrl = useAppDownloadUrl();
  const showToast = useToastStore((s) => s.show);

  const [password, setPassword] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<ClientCredentials | null>(null);
  const inFlight = useRef(false);

  const submit = useCallback(async (): Promise<void> => {
    if (inFlight.current) return;
    const invalid = clientPasswordError(password);
    setFieldError(invalid);
    setFailure(null);
    if (invalid) return;

    inFlight.current = true;
    setSaving(true);
    try {
      const credentials = await hierarchyApi.resetClientPassword(userId, password);
      setResult(credentials);
      showToast({ tone: 'accent', title: 'Password reset' });
    } catch (e) {
      const err = isNormalisedError(e) ? e : normaliseError(e, 'hierarchy.resetClientPassword');
      const access = managerAccessOf(err);
      if (access) {
        setFailure(managerAccessMessage(access).message);
        void useMyUsersStore.getState().load();
      } else if (err.code === 'VALIDATION_ERROR') {
        setFieldError(err.message);
      } else {
        // 403 FORBIDDEN here means the client is no longer this manager's.
        setFailure(err.message);
      }
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }, [password, showToast, userId]);

  const back = (
    <IconButton onPress={navigation.goBack} accessibilityLabel="Back" disabled={saving}>
      <BackIcon />
    </IconButton>
  );

  if (result) {
    return (
      <Screen sunken edges={['top']}>
        <Header title="Password reset" subtitle={result.name || result.loginId} left={back} />
        <CredentialsResult
          credentials={result}
          mode="reset"
          brand={brand}
          downloadUrl={downloadUrl}
          onDone={navigation.goBack}
        />
      </Screen>
    );
  }

  return (
    <Screen sunken edges={['top']}>
      <Header title="Reset password" subtitle={name || loginId || undefined} left={back} />
      <KeyboardAvoider>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          {failure ? <Banner tone="danger" message={failure} /> : null}

          <Card style={styles.card}>
            <ValueRow label="Client" value={name || '—'} dense />
            <ValueRow label="Login ID" value={loginId ?? '—'} dense />
          </Card>

          <Card style={styles.card}>
            <TextField
              label="New password"
              value={password}
              onChange={(v) => {
                setPassword(v);
                setFieldError(null);
              }}
              placeholder="Leave blank to generate one"
              error={fieldError}
            />
            <AppText variant="caption" tone="tertiary">
              The client is signed out on every device and signs in with the new password. It is shown once —
              send it in the welcome message.
            </AppText>
          </Card>

          <Button
            label="Reset password"
            onPress={() => void submit()}
            loading={saving}
            disabled={saving}
            style={styles.submit}
          />
        </ScrollView>
      </KeyboardAvoider>
    </Screen>
  );
};

const styles = StyleSheet.create({
  content: { padding: spacing.md, gap: spacing.sm, paddingBottom: spacing.xxl },
  card: { padding: spacing.md, gap: spacing.sm },
  submit: { marginTop: spacing.sm },
});
