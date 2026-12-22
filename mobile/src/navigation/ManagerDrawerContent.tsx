import type { DrawerContentComponentProps } from '@react-navigation/drawer';
import { DrawerActions } from '@react-navigation/native';
import React, { useCallback } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BrandLogo } from '@/components/common/BrandLogo';
import { LogoutIcon, ProfileIcon, UsersIcon } from '@/components/common/MenuIcons';
import { AppText } from '@/components/common/Text';
import { radius, spacing } from '@/constants/theme';
import { useAuthStore } from '@/store/authStore';
import { selectBrand, useSiteContentStore } from '@/store/siteContentStore';

import { INK } from './DrawerContent';
import type { ManagerStackParamList } from './types';

interface Row {
  key: string;
  label: string;
  Icon: React.ComponentType<{ color: string }>;
  screen: keyof Pick<ManagerStackParamList, 'MyUsers' | 'ManagerAccount'>;
}

/**
 * Everything a manager does in the app — the spec's three tasks live on My
 * Users (list, New client, Reset password). Deposits, withdrawals, orders and
 * reports stay in the web console on purpose, so they are not offered here as
 * rows that would only say "use the web".
 */
const ROWS: readonly Row[] = [
  { key: 'users', label: 'My Users', Icon: UsersIcon, screen: 'MyUsers' },
  { key: 'account', label: 'Profile & security', Icon: ProfileIcon, screen: 'ManagerAccount' },
];

/**
 * The manager area's drawer — the trader drawer's panel (same black ink, same
 * header, Log Out pinned to the bottom edge) without the trading rows: a
 * manager has no account to switch and no balance to show.
 */
export const ManagerDrawerContent = ({ navigation }: DrawerContentComponentProps): React.JSX.Element => {
  const insets = useSafeAreaInsets();
  const brand = useSiteContentStore(selectBrand);
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);

  const close = useCallback(() => navigation.dispatch(DrawerActions.closeDrawer()), [navigation]);

  const go = useCallback(
    (screen: Row['screen']) => {
      // Navigate first, then close: the screen is already there when the panel slides away.
      navigation.navigate('ManagerHome', { screen });
      close();
    },
    [close, navigation],
  );

  const onLogout = useCallback(() => {
    close();
    void logout();
  }, [close, logout]);

  const who = user?.name?.trim() || user?.email || 'Manager';

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.brand}>
          <BrandLogo variant="icon" height={42} />
          <View style={styles.rowText}>
            <AppText variant="heading" weight="700" style={[styles.brandName, { color: INK.text }]} numberOfLines={1}>
              {brand.name}
            </AppText>
            <AppText variant="body" style={[styles.brandSub, { color: INK.muted }]} numberOfLines={1}>
              {who}
            </AppText>
            <AppText variant="caption" weight="600" uppercase style={{ color: INK.accent }}>
              Manager
            </AppText>
          </View>
        </View>

        <View style={styles.menu}>
          {ROWS.map((row) => (
            <Pressable
              key={row.key}
              onPress={() => go(row.screen)}
              android_ripple={{ color: INK.wash }}
              style={styles.row}
              accessibilityRole="button"
            >
              <row.Icon color={INK.muted} />
              <AppText variant="heading" weight="600" style={[styles.rowText, { color: INK.text }]}>
                {row.label}
              </AppText>
              <AppText variant="caption" style={{ color: INK.faint }}>
                ›
              </AppText>
            </Pressable>
          ))}
        </View>
      </ScrollView>

      <Pressable
        onPress={onLogout}
        android_ripple={{ color: INK.wash }}
        style={[styles.logout, { marginBottom: insets.bottom + spacing.md }]}
        accessibilityRole="button"
      >
        <LogoutIcon color={INK.danger} />
        <AppText variant="label" weight="600" style={{ color: INK.danger }}>
          Log Out
        </AppText>
      </Pressable>
    </View>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: INK.bg },
  scroll: { paddingBottom: spacing.lg, flexGrow: 1 },
  brand: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.lg,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.md,
    paddingBottom: spacing.lg,
    marginBottom: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: INK.line,
  },
  rowText: { flex: 1, gap: 1 },
  brandName: { lineHeight: 21 },
  brandSub: { lineHeight: 17 },
  menu: { marginTop: spacing.md, gap: 2 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xl,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.lg + 2,
  },
  logout: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    marginTop: spacing.md,
    marginHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: INK.line,
  },
});
