import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { Button } from '@/components/common/Button';
import { ConnectionPill } from '@/components/common/ConnectionPill';
import { DrawerButton } from '@/components/common/DrawerButton';
import { Card, Divider, Screen, SectionTitle, ValueRow } from '@/components/common/Screen';
import { Sheet } from '@/components/common/Sheet';
import { AppText } from '@/components/common/Text';
import { ENV } from '@/constants/env';
import { spacing } from '@/constants/theme';
import { useAccountBalance } from '@/hooks/useAccountBalance';
import { useTheme } from '@/hooks/useTheme';
import type { MoreStackParamList } from '@/navigation/types';
import { useAccountStore } from '@/store/accountStore';
import { useAuthStore } from '@/store/authStore';
import { displayEmail } from '@/utils/accountIdentity';
import { formatLeverage, formatMoney } from '@/utils/format';

type Props = NativeStackScreenProps<MoreStackParamList, 'MoreMenu'>;

/**
 * Account switcher, settings entry point and sign-out.
 *
 * The account switcher lives here rather than behind a tab because
 * switching accounts is rare but consequential — it swaps the entire
 * book, so it should take a deliberate act, not a stray tap on a tab bar.
 */
export const MoreScreen = ({ navigation }: Props): React.JSX.Element => {
  const { colors } = useTheme();

  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);

  const accounts = useAccountStore((s) => s.accounts);
  const selectedId = useAccountStore((s) => s.selectedId);
  const balance = useAccountBalance();
  const select = useAccountStore((s) => s.select);

  const [switcherVisible, setSwitcherVisible] = useState(false);
  const [signOutVisible, setSignOutVisible] = useState(false);

  const selected = accounts.find((a) => a.id === selectedId) ?? null;

  const handleSelect = useCallback(
    (accountId: string) => {
      select(accountId);
      setSwitcherVisible(false);
    },
    [select],
  );

  return (
    <Screen sunken>
      <View style={[styles.header, { backgroundColor: colors.surface, borderBottomColor: colors.border }]}>
        <DrawerButton />
        <View style={styles.headerText}>
          <AppText variant="title">{user?.name ?? displayEmail(user?.email) ?? 'Account'}</AppText>
          {/* A desk-created client's generated @desk.invalid address is never shown. */}
          {displayEmail(user?.email) ? (
            <AppText variant="caption" tone="tertiary">
              {displayEmail(user?.email)}
            </AppText>
          ) : null}
        </View>
        <ConnectionPill compact />
      </View>

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <SectionTitle>Trading account</SectionTitle>

        <Card style={styles.card} padded={false} onPress={() => setSwitcherVisible(true)}>
          <View style={styles.accountRow}>
            <View style={styles.accountInfo}>
              <AppText variant="heading" weight="600">
                {selected?.nickname ?? selected?.accountType ?? 'No account'}
              </AppText>
              <AppText variant="caption" tone="tertiary" numeric>
                {selected?.accountNumber ?? '—'} · {formatLeverage(selected?.leverage)}
              </AppText>
            </View>
            <View style={styles.accountBalance}>
              <AppText variant="heading" numeric weight="600">
                {balance ? formatMoney(balance.equity, balance.currency) : '—'}
              </AppText>
              <AppText variant="micro" tone="accent" weight="600">
                SWITCH ›
              </AppText>
            </View>
          </View>
        </Card>

        <SectionTitle>App</SectionTitle>

        <Card style={styles.card} padded={false}>
          <MenuRow label="Settings" onPress={() => navigation.navigate('Settings')} />
          <Divider inset={spacing.lg} />
          <MenuRow label="Account details" onPress={() => navigation.navigate('AccountDetail')} />
          <MenuRow label="Broker terminal" onPress={() => navigation.navigate('Brokers')} />
          <Divider inset={spacing.lg} />
          <MenuRow label="Funds" onPress={() => navigation.navigate('Funds')} />
          <Divider inset={spacing.lg} />
          <Divider inset={spacing.lg} />
          <MenuRow label="Profile" onPress={() => navigation.navigate('Profile')} />
        </Card>

        <SectionTitle>Connection</SectionTitle>

        <Card style={styles.card}>
          <ValueRow label="Server" value={hostOf(ENV.apiBaseUrl)} dense />
          <ValueRow label="Stream" value={hostOf(ENV.wsUrl)} dense />
          {ENV.enableMockFeed ? (
            <ValueRow label="Price source" value="Simulated (dev)" valueTone="warning" dense />
          ) : null}
        </Card>

        <View style={styles.signOut}>
          <Button
            label="Sign out"
            onPress={() => setSignOutVisible(true)}
            variant="secondary"
            fullWidth
          />
        </View>

        <AppText variant="micro" tone="tertiary" style={styles.version}>
          Terminal 1.0.0
        </AppText>
      </ScrollView>

      <Sheet
        visible={switcherVisible}
        onClose={() => setSwitcherVisible(false)}
        title="Switch account"
        subtitle="Positions and history reload for the selected account"
        scrollable
      >
        {accounts.map((account) => {
          const active = account.id === selectedId;
          return (
            <Pressable
              key={account.id}
              onPress={() => handleSelect(account.id)}
              style={[
                styles.switcherRow,
                {
                  borderColor: active ? colors.accent : colors.border,
                  backgroundColor: active ? colors.accentSoft : 'transparent',
                },
              ]}
            >
              <View style={styles.switcherInfo}>
                <AppText variant="label" weight="600">
                  {account.nickname ?? account.accountType}
                </AppText>
                <AppText variant="caption" tone="tertiary" numeric>
                  {account.accountNumber} · {account.baseCurrency} · {formatLeverage(account.leverage)}
                </AppText>
              </View>
              {active ? (
                <AppText variant="label" tone="accent" weight="700">
                  ✓
                </AppText>
              ) : null}
            </Pressable>
          );
        })}
        {accounts.length === 0 ? (
          <AppText variant="body" tone="tertiary">
            No trading accounts are available on this login.
          </AppText>
        ) : null}
      </Sheet>

      <Sheet
        visible={signOutVisible}
        onClose={() => setSignOutVisible(false)}
        title="Sign out?"
        scrollable={false}
        footer={
          <>
            <Button
              label="Cancel"
              onPress={() => setSignOutVisible(false)}
              variant="secondary"
              style={styles.flex}
            />
            <Button
              label="Sign out"
              onPress={() => {
                setSignOutVisible(false);
                void logout();
              }}
              variant="danger"
              style={styles.flex}
            />
          </>
        }
      >
        <AppText variant="body" tone="secondary">
          Your open positions stay open and continue to run. Signing out only removes this device's
          access to the account.
        </AppText>
      </Sheet>
    </Screen>
  );
};

const MenuRow = ({ label, onPress }: { label: string; onPress: () => void }): React.JSX.Element => {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      android_ripple={{ color: colors.surfaceSunken }}
      style={({ pressed }) => [styles.menuRow, { opacity: pressed ? 0.7 : 1 }]}
    >
      <AppText variant="label" weight="500">
        {label}
      </AppText>
      <AppText variant="heading" tone="tertiary">
        ›
      </AppText>
    </Pressable>
  );
};

/** Host only — the full URL is noise in a settings list. */
const hostOf = (url: string): string => {
  const match = /^[a-z]+:\/\/([^/]+)/i.exec(url);
  return match?.[1] ?? url;
};

const styles = StyleSheet.create({
  flex: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.lg,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: spacing.lg,
  },
  headerText: { flex: 1, gap: 1 },
  content: { paddingBottom: spacing.xxl },
  card: { marginHorizontal: spacing.lg },
  accountRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: spacing.lg,
    gap: spacing.lg,
  },
  accountInfo: { flex: 1, gap: 2 },
  accountBalance: { alignItems: 'flex-end', gap: 2 },
  menuRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.lg,
  },
  switcherRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 6,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.lg,
    gap: spacing.lg,
  },
  switcherInfo: { flex: 1, gap: 2 },
  signOut: { paddingHorizontal: spacing.lg, paddingTop: spacing.xxl },
  version: { textAlign: 'center', paddingTop: spacing.lg },
});
