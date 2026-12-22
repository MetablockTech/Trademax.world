import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { Button, IconButton } from '@/components/common/Button';
import { BackIcon } from '@/components/common/MenuIcons';
import { Segmented, TextField } from '@/components/common/Controls';
import { Banner } from '@/components/common/Feedback';
import { Card, Header, Screen, SectionTitle, ValueRow } from '@/components/common/Screen';
import { AppText } from '@/components/common/Text';
import { DevicesView } from '@/components/profile/DevicesView';
import { KycView } from '@/components/profile/KycView';
import { SecurityView } from '@/components/profile/SecurityView';
import { authApi } from '@/api/auth.api';
import { useToastStore } from '@/store/toastStore';
import { ENDPOINTS } from '@/constants/env';
import { spacing } from '@/constants/theme';
import type { MoreStackParamList } from '@/navigation/types';
import { useAuthStore } from '@/store/authStore';
import { selectBrand, useSiteContentStore } from '@/store/siteContentStore';
import type { NormalisedError } from '@/types/api';
import { displayEmail, isPlaceholderEmail, loginIdOf, serverNameOf } from '@/utils/accountIdentity';
import { isNormalisedError, normaliseError } from '@/utils/errors';

import { put } from '@/api/client';

type Props = NativeStackScreenProps<MoreStackParamList, 'Profile'>;

/** Profile.jsx's tabs: profile | kyc | security | devices. */
type ProfileTab = 'profile' | 'kyc' | 'security' | 'devices';

const TABS: readonly { value: ProfileTab; label: string }[] = [
  { value: 'profile', label: 'Profile' },
  { value: 'kyc', label: 'KYC' },
  { value: 'security', label: 'Security' },
  { value: 'devices', label: 'Devices' },
];

/**
 * The fields PUT /api/user/profile accepts.
 *
 * Exactly these four — the controller whitelists them and silently drops
 * anything else, so offering a box the server will ignore would look like the
 * app losing the edit.
 */
interface ProfileForm {
  firstName: string;
  lastName: string;
  phone: string;
  country: string;
}

/** Name is stored as two fields server-side but shown as one on login. */
const splitName = (full: string | null | undefined): { firstName: string; lastName: string } => {
  const parts = String(full ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: '', lastName: '' };
  return { firstName: parts[0] as string, lastName: parts.slice(1).join(' ') };
};

export const ProfileScreen = ({ navigation }: Props): React.JSX.Element => {
  const user = useAuthStore((s) => s.user);
  const refresh = useAuthStore((s) => s.restore);
  // The "server" a client signs in to is the broker's brand — the same name
  // the login screen shows.
  const brand = useSiteContentStore(selectBrand);
  // A desk-created client has a generated `@desk.invalid` address that is
  // nobody's mailbox: never show it, and never offer to verify it.
  const email = displayEmail(user?.email);
  const placeholderEmail = isPlaceholderEmail(user?.email);

  const [form, setForm] = useState<ProfileForm>(() => ({
    ...splitName(user?.name),
    phone: '',
    country: '',
  }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<NormalisedError | null>(null);
  const [saved, setSaved] = useState(false);
  const [tab, setTab] = useState<ProfileTab>('profile');
  const [resending, setResending] = useState(false);
  const showToast = useToastStore((s) => s.show);

  // Profile.jsx resend: an address already verified elsewhere refreshes the
  // user instead of claiming an email went out.
  const resendVerification = useCallback(async (): Promise<void> => {
    setResending(true);
    try {
      const { alreadyVerified } = await authApi.resendVerification();
      if (alreadyVerified) {
        await refresh();
        showToast({ tone: 'accent', title: 'Your email is already verified' });
      } else {
        showToast({ tone: 'accent', title: 'Verification email sent', message: 'Check your inbox for the link.' });
      }
    } catch (e) {
      const err = isNormalisedError(e) ? e : normaliseError(e, 'auth.resendVerification');
      showToast({ tone: 'down', title: 'Email not sent', message: err.message });
    } finally {
      setResending(false);
    }
  }, [refresh, showToast]);

  // Re-seed if the signed-in user changes underneath this screen.
  useEffect(() => {
    setForm((f) => ({ ...f, ...splitName(user?.name) }));
  }, [user?.name]);

  const set = useCallback((key: keyof ProfileForm, value: string) => {
    setForm((f) => ({ ...f, [key]: value }));
    setSaved(false);
  }, []);

  const onSave = useCallback(async (): Promise<void> => {
    setSaving(true);
    setError(null);
    try {
      // Only what was actually filled. Sending an empty string would CLEAR a
      // phone or country the trader set on the web and never touched here —
      // this screen does not read those back, so it must not overwrite them.
      const body: Partial<ProfileForm> = {};
      if (form.firstName.trim()) body.firstName = form.firstName.trim();
      if (form.lastName.trim()) body.lastName = form.lastName.trim();
      if (form.phone.trim()) body.phone = form.phone.trim();
      if (form.country.trim()) body.country = form.country.trim().toUpperCase().slice(0, 2);

      await put(ENDPOINTS.profile, body, {}, 'user.updateProfile');
      // Pull the canonical record back rather than patching local state: the
      // server normalises the country and may reject part of the edit.
      await refresh();
      setSaved(true);
    } catch (e) {
      setError(isNormalisedError(e) ? e : normaliseError(e, 'user.updateProfile'));
    } finally {
      setSaving(false);
    }
  }, [form, refresh]);

  const dirty =
    form.firstName.trim().length > 0 ||
    form.lastName.trim().length > 0 ||
    form.phone.trim().length > 0 ||
    form.country.trim().length > 0;

  return (
    <Screen sunken edges={['top']}>
      <Header
        title="Profile"
        left={
          <IconButton onPress={navigation.goBack} accessibilityLabel="Back" disabled={saving}>
            <BackIcon />
          </IconButton>
        }
      />
      <View style={styles.tabs}>
        <Segmented options={TABS} value={tab} onChange={setTab} />
      </View>

      {tab === 'kyc' ? (
        <KycView />
      ) : tab === 'security' ? (
        <SecurityView />
      ) : tab === 'devices' ? (
        <DevicesView />
      ) : (
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {error ? <Banner message={error.message} tone="danger" /> : null}
        {saved ? <Banner message="Profile updated." tone="info" /> : null}

        <SectionTitle>Account</SectionTitle>
        <Card style={styles.card}>
          {/* What the client signs in with: the Login ID, on the broker's
              server. Read-only. */}
          <ValueRow label="Login ID" value={loginIdOf(user) ?? '—'} dense />
          <ValueRow label="Server" value={serverNameOf(brand.name)} dense />
          {/* Read-only: changing the email is a re-verification flow this
              screen does not implement. */}
          <ValueRow label="Email" value={email ?? '—'} dense />
          {placeholderEmail ? null : (
            <ValueRow
              label="Email verified"
              value={user?.emailVerified ? 'Yes' : 'Not verified'}
              dense
            />
          )}
          <ValueRow label="Role" value={user?.role ?? '—'} dense />
          <ValueRow
            label="Two-factor"
            value={user?.twoFactorEnabled ? 'Enabled' : 'Off'}
            dense
          />
          {user && !user.emailVerified && !placeholderEmail ? (
            <Button
              label="Resend verification email"
              variant="secondary"
              size="sm"
              onPress={() => void resendVerification()}
              loading={resending}
              disabled={resending}
            />
          ) : null}
        </Card>

        <SectionTitle>Your details</SectionTitle>
        <Card style={styles.card}>
          <TextField
            label="First name"
            value={form.firstName}
            onChange={(v) => set('firstName', v)}
            autoCapitalize="words"
          />
          <TextField
            label="Last name"
            value={form.lastName}
            onChange={(v) => set('lastName', v)}
            autoCapitalize="words"
          />
          <TextField
            label="Phone"
            value={form.phone}
            onChange={(v) => set('phone', v)}
            placeholder="With country code"
            keyboardType="phone-pad"
          />
          <TextField
            label="Country"
            value={form.country}
            onChange={(v) => set('country', v)}
            placeholder="Two-letter code, e.g. IN"
            autoCapitalize="characters"
          />
        </Card>

        <AppText variant="micro" tone="tertiary" style={styles.note}>
          Only the boxes you fill are sent. A field left blank keeps whatever is already on your
          account rather than clearing it.
        </AppText>

        <Button
          label="Save changes"
          onPress={() => void onSave()}
          disabled={!dirty || saving}
          loading={saving}
          style={styles.submit}
        />
      </ScrollView>
      )}
    </Screen>
  );
};

const styles = StyleSheet.create({
  content: { padding: spacing.md, gap: spacing.sm, paddingBottom: spacing.xl },
  card: { padding: spacing.md, gap: spacing.sm },
  note: { paddingHorizontal: spacing.xs },
  submit: { marginTop: spacing.sm },
  tabs: { paddingHorizontal: spacing.md, paddingBottom: spacing.sm },
});
