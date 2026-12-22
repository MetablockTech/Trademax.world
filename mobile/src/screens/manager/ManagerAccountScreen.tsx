import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { Button } from '@/components/common/Button';
import { Segmented } from '@/components/common/Controls';
import { DrawerButton } from '@/components/common/DrawerButton';
import { Card, Header, Screen, SectionTitle, ValueRow } from '@/components/common/Screen';
import { AppText } from '@/components/common/Text';
import { DevicesView } from '@/components/profile/DevicesView';
import { SecurityView } from '@/components/profile/SecurityView';
import { spacing } from '@/constants/theme';
import type { ManagerStackParamList } from '@/navigation/types';
import { useAuthStore } from '@/store/authStore';
import { displayEmail } from '@/utils/accountIdentity';

type Props = NativeStackScreenProps<ManagerStackParamList, 'ManagerAccount'>;

type Tab = 'account' | 'security' | 'devices';

const TABS: readonly { value: Tab; label: string }[] = [
  { value: 'account', label: 'Account' },
  { value: 'security', label: 'Security' },
  { value: 'devices', label: 'Devices' },
];

/**
 * The manager's own account: who is signed in, the password change and 2FA
 * (Profile → Security, shared with the trader app — the same server rules and
 * the same "keep THIS phone signed in"), the signed-in devices, and Log out.
 *
 * Not the trader's Profile screen: a manager has no KYC to file and no
 * trading details to edit, so those tabs are not offered.
 */
export const ManagerAccountScreen = (_props: Props): React.JSX.Element => {
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const [tab, setTab] = useState<Tab>('account');

  return (
    <Screen sunken edges={['top']}>
      <Header title="Profile" subtitle="Manager" left={<DrawerButton />} />
      <View style={styles.tabs}>
        <Segmented options={TABS} value={tab} onChange={setTab} />
      </View>

      {tab === 'security' ? (
        <SecurityView />
      ) : tab === 'devices' ? (
        <DevicesView />
      ) : (
        <ScrollView contentContainerStyle={styles.content}>
          <SectionTitle>Signed in as</SectionTitle>
          <Card style={styles.card}>
            <ValueRow label="Name" value={user?.name?.trim() || '—'} dense />
            <ValueRow label="Email" value={displayEmail(user?.email) || '—'} dense />
            <ValueRow label="User ID" value={user?.userUid ?? '—'} dense />
            <ValueRow label="Role" value="Manager" dense />
          </Card>
          <AppText variant="caption" tone="tertiary" style={styles.note}>
            Deposits, withdrawals, orders and reports for your clients are in the web console.
          </AppText>
          <Button label="Log out" variant="danger" onPress={() => void logout()} style={styles.logout} />
        </ScrollView>
      )}
    </Screen>
  );
};

const styles = StyleSheet.create({
  tabs: { paddingHorizontal: spacing.md, paddingBottom: spacing.sm, paddingTop: spacing.sm },
  content: { padding: spacing.md, gap: spacing.sm, paddingBottom: spacing.xl },
  card: { padding: spacing.md, gap: spacing.sm },
  note: { paddingHorizontal: spacing.xs },
  logout: { marginTop: spacing.md },
});
