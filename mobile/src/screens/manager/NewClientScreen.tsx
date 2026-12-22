import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useRef, useState } from 'react';
import { ScrollView, StyleSheet } from 'react-native';

import { hierarchyApi, managerAccessOf } from '@/api/hierarchy.api';
import { Button, IconButton } from '@/components/common/Button';
import { TextField } from '@/components/common/Controls';
import { Banner } from '@/components/common/Feedback';
import { KeyboardAvoider } from '@/components/common/KeyboardAvoider';
import { BackIcon } from '@/components/common/MenuIcons';
import { Card, Header, Screen } from '@/components/common/Screen';
import { AppText } from '@/components/common/Text';
import { CredentialsResult } from '@/components/manager/CredentialsResult';
import { spacing } from '@/constants/theme';
import { useAppDownloadUrl } from '@/hooks/useAppDownloadUrl';
import type { ManagerStackParamList } from '@/navigation/types';
import { useMyUsersStore } from '@/store/myUsersStore';
import { selectBrand, useSiteContentStore } from '@/store/siteContentStore';
import { useToastStore } from '@/store/toastStore';
import type { ClientCredentials, NewClientForm } from '@/types/manager';
import { isNormalisedError, normaliseError } from '@/utils/errors';
import {
  EMPTY_NEW_CLIENT,
  fieldForClientError,
  managerAccessMessage,
  sanitizeAmount,
  sanitizeLeverage,
  validateNewClient,
  type NewClientErrors,
} from '@/utils/managerClients';

type Props = NativeStackScreenProps<ManagerStackParamList, 'NewClient'>;

/**
 * New client — the web's NewClientModal (mode 'create'): name, optional
 * email and phone, leverage, an opening amount, and a password or a
 * generated one. The server opens a live Standard account, credits the
 * amount, and returns the credentials ONCE; this screen then turns into the
 * result — the welcome message with Share and Copy.
 *
 * The credentials are held in this screen's state and nowhere else, so they
 * are gone the moment it closes, as the server intends.
 */
export const NewClientScreen = ({ navigation }: Props): React.JSX.Element => {
  const brand = useSiteContentStore(selectBrand).name;
  const downloadUrl = useAppDownloadUrl();
  const showToast = useToastStore((s) => s.show);

  const [form, setForm] = useState<NewClientForm>(EMPTY_NEW_CLIENT);
  const [errors, setErrors] = useState<NewClientErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<ClientCredentials | null>(null);
  // A double tap must not open two clients: the state update that disables
  // the button lands a frame after the second tap can.
  const inFlight = useRef(false);

  const set = useCallback((key: keyof NewClientForm, value: string) => {
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((e) => (e[key] ? { ...e, [key]: undefined } : e));
  }, []);

  const submit = useCallback(async (): Promise<void> => {
    if (inFlight.current) return;
    const found = validateNewClient(form);
    setErrors(found);
    setFailure(null);
    if (Object.keys(found).length > 0) return;

    inFlight.current = true;
    setSaving(true);
    try {
      const credentials = await hierarchyApi.createClient(form);
      setResult(credentials);
      showToast({ tone: 'accent', title: 'Client created' });
      // The list behind this screen shows them when the manager goes back.
      void useMyUsersStore.getState().load({ refresh: true });
    } catch (e) {
      const err = isNormalisedError(e) ? e : normaliseError(e, 'hierarchy.createClient');
      const access = managerAccessOf(err);
      const field = fieldForClientError(err.code);
      if (access) {
        setFailure(managerAccessMessage(access).message);
        // The list learns it too, rather than offering New client again.
        void useMyUsersStore.getState().load();
      } else if (field) {
        setErrors({ [field]: err.message });
      } else if (err.kind === 'network' || err.kind === 'timeout') {
        // The request may have reached the server: sending it again could
        // open the same client twice.
        setFailure('No answer from the server — the client may have been created. Check My Users before trying again.');
      } else {
        setFailure(err.message);
      }
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }, [form, showToast]);

  const back = (
    <IconButton onPress={navigation.goBack} accessibilityLabel="Back" disabled={saving}>
      <BackIcon />
    </IconButton>
  );

  if (result) {
    return (
      <Screen sunken edges={['top']}>
        <Header title="Client created" subtitle={result.name || result.loginId} left={back} />
        <CredentialsResult
          credentials={result}
          mode="create"
          brand={brand}
          downloadUrl={downloadUrl}
          onDone={navigation.goBack}
        />
      </Screen>
    );
  }

  return (
    <Screen sunken edges={['top']}>
      <Header title="New client" subtitle="Opens a live account" left={back} />
      <KeyboardAvoider>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          {failure ? <Banner tone="danger" message={failure} /> : null}

          <Card style={styles.card}>
            <TextField
              label="First name *"
              value={form.firstName}
              onChange={(v) => set('firstName', v)}
              placeholder="First name"
              autoCapitalize="words"
              error={errors.firstName}
            />
            <TextField
              label="Last name"
              value={form.lastName}
              onChange={(v) => set('lastName', v)}
              placeholder="Last name"
              autoCapitalize="words"
              error={errors.lastName}
            />
            <TextField
              label="Email (optional)"
              value={form.email}
              onChange={(v) => set('email', v)}
              placeholder="Login ID works without it"
              keyboardType="email-address"
              error={errors.email}
            />
            <TextField
              label="Phone"
              value={form.phone}
              onChange={(v) => set('phone', v)}
              placeholder="With country code"
              keyboardType="phone-pad"
              error={errors.phone}
            />
            <TextField
              label="Leverage (1:x)"
              value={form.leverage}
              onChange={(v) => set('leverage', sanitizeLeverage(v))}
              placeholder="100"
              keyboardType="number-pad"
              error={errors.leverage}
            />
            <TextField
              label="Opening amount (USD)"
              value={form.amount}
              onChange={(v) => set('amount', sanitizeAmount(v))}
              placeholder="0"
              keyboardType="decimal-pad"
              error={errors.amount}
            />
          </Card>

          <Card style={styles.card}>
            <TextField
              label="Password"
              value={form.password}
              onChange={(v) => set('password', v)}
              placeholder="Leave blank to generate one"
              error={errors.password}
            />
            <AppText variant="caption" tone="tertiary">
              Shown once after saving — copy it into the welcome message. It is never stored in plain text.
            </AppText>
          </Card>

          <Button
            label="Create client"
            onPress={() => void submit()}
            loading={saving}
            disabled={saving || !form.firstName.trim()}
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
