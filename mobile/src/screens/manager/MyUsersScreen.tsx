import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, Platform, RefreshControl, StyleSheet, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';

import { Button } from '@/components/common/Button';
import { DrawerButton } from '@/components/common/DrawerButton';
import { Banner, EmptyState, LoadingView } from '@/components/common/Feedback';
import { Header, Screen } from '@/components/common/Screen';
import { SearchField } from '@/components/common/SearchField';
import { AppText } from '@/components/common/Text';
import { radius, spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import type { ManagerStackParamList } from '@/navigation/types';
import { useAuthStore } from '@/store/authStore';
import { useMyUsersStore } from '@/store/myUsersStore';
import type { ManagedUser } from '@/types/manager';
import { displayEmail } from '@/utils/accountIdentity';
import { formatDate } from '@/utils/format';
import { managerAccessMessage } from '@/utils/managerClients';

type Props = NativeStackScreenProps<ManagerStackParamList, 'MyUsers'>;

const MONO = Platform.select({ ios: 'Menlo', default: 'monospace' });

/**
 * My Users — the web admin's /my-users (ManagerDashboard.jsx) on a phone:
 * the manager's own clients, newest first, with the server's search (name,
 * email, phone), pull to refresh and the next page as the list nears its end.
 * "+ New" opens a client; each row resets that client's password and — with
 * the DEPOSITS module (Add Funds) switched on — adds funds to their account.
 *
 * When the server will not hand the list over, the screen says why in words
 * the manager can act on — User Management switched off (ask the admin),
 * the manager's access disabled, or the module off on this server — rather
 * than an error.
 */
export const MyUsersScreen = ({ navigation }: Props): React.JSX.Element => {
  const { colors } = useTheme();
  const logout = useAuthStore((s) => s.logout);
  const refreshUser = useAuthStore((s) => s.refreshUser);
  // Manager Access Control → DEPOSITS ("Add Funds"); the server enforces it too.
  const canAddFunds = useAuthStore((s) => s.user?.managerPermissions?.DEPOSITS === true);
  const s = useMyUsersStore(
    useShallow((st) => ({
      users: st.users,
      query: st.query,
      total: st.total,
      loaded: st.loaded,
      loading: st.loading,
      refreshing: st.refreshing,
      loadingMore: st.loadingMore,
      error: st.error,
      access: st.access,
    })),
  );
  const load = useMyUsersStore((st) => st.load);
  const loadMore = useMyUsersStore((st) => st.loadMore);

  // What is typed; the list follows it when the search is submitted.
  const [typed, setTyped] = useState(() => useMyUsersStore.getState().query);

  useEffect(() => {
    void load();
  }, [load]);

  // Pull to refresh also re-reads the manager's module switches.
  const onRefresh = useCallback(() => {
    void refreshUser();
    void load({ refresh: true });
  }, [load, refreshUser]);
  const onSearch = useCallback((v: string) => void load({ search: v.trim() }), [load]);

  const renderItem = useCallback(
    ({ item }: { item: ManagedUser }) => (
      <UserRow
        user={item}
        onReset={() =>
          navigation.navigate('ResetClientPassword', { userId: item.id, name: item.name, loginId: item.loginId })
        }
        onAddFunds={
          canAddFunds
            ? () => navigation.navigate('AddClientFunds', { userId: item.id, name: item.name, loginId: item.loginId })
            : undefined
        }
      />
    ),
    [navigation, canAddFunds],
  );

  const granted = s.access === 'granted';
  const subtitle = granted && s.loaded ? `${s.total} ${s.total === 1 ? 'client' : 'clients'}` : 'Your assigned clients';

  let body: React.ReactNode;
  if (s.access !== 'granted') {
    const notice = managerAccessMessage(s.access);
    body =
      s.access === 'disabled' ? (
        <EmptyState title={notice.title} message={notice.message} actionLabel="Log out" onAction={() => void logout()} />
      ) : (
        <EmptyState title={notice.title} message={notice.message} actionLabel="Check again" onAction={() => void load()} />
      );
  } else if (!s.loaded || (s.loading && s.users.length === 0)) {
    body = <LoadingView label="Loading your users" />;
  } else if (s.error && s.users.length === 0) {
    // Always offers a retry (ErrorView keeps it for "retryable" kinds only):
    // asking for the list again is harmless whatever went wrong.
    body = (
      <EmptyState
        title="Could not load your users"
        message={s.error.message}
        actionLabel="Try again"
        onAction={() => void load()}
      />
    );
  } else {
    body = (
      <FlatList
        data={s.users}
        keyExtractor={(u) => u.id}
        renderItem={renderItem}
        contentContainerStyle={s.users.length === 0 ? styles.emptyList : styles.list}
        keyboardShouldPersistTaps="handled"
        onEndReachedThreshold={0.4}
        onEndReached={() => void loadMore()}
        refreshControl={<RefreshControl refreshing={s.refreshing} onRefresh={onRefresh} tintColor={colors.accent} />}
        ListHeaderComponent={
          // The list a failed refresh could not replace stays, marked as such.
          s.error ? <Banner tone="warning" message={`${s.error.message} Showing the last list.`} /> : null
        }
        ListFooterComponent={s.loadingMore ? <ActivityIndicator style={styles.more} color={colors.accent} /> : null}
        ListEmptyComponent={
          s.query ? (
            <EmptyState title="No users match" message="Search by name, email or phone." />
          ) : (
            <EmptyState
              title="No users assigned to you yet"
              message="Open a client with New client — they appear here."
              actionLabel="New client"
              onAction={() => navigation.navigate('NewClient')}
            />
          )
        }
      />
    );
  }

  return (
    <Screen sunken edges={['top']}>
      <Header
        title="My Users"
        subtitle={subtitle}
        left={<DrawerButton />}
        right={
          granted ? (
            <Button label="+ New" size="sm" variant="ghost" onPress={() => navigation.navigate('NewClient')} />
          ) : null
        }
      />
      {granted ? (
        <View style={styles.controls}>
          <SearchField
            value={typed}
            onChange={setTyped}
            placeholder="Search name, email or phone"
            onSubmit={onSearch}
            testID="my-users-search"
          />
        </View>
      ) : null}
      {body}
    </Screen>
  );
};

const KYC_TONE: Record<string, 'up' | 'warning' | 'down'> = {
  APPROVED: 'up',
  PENDING: 'warning',
  REJECTED: 'down',
};

/** One client: name and status, Login ID, how to reach them, Reset password and (if allowed) Add funds. */
const UserRow = ({
  user,
  onReset,
  onAddFunds,
}: {
  user: ManagedUser;
  onReset: () => void;
  onAddFunds?: () => void;
}): React.JSX.Element => {
  const { colors } = useTheme();
  const contact = [displayEmail(user.email), user.phone].filter(Boolean).join(' · ');
  return (
    <View style={[styles.row, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <View style={styles.rowTop}>
        <AppText variant="heading" weight="700" numberOfLines={1} style={styles.flex}>
          {user.name || '—'}
        </AppText>
        <AppText variant="micro" weight="700" uppercase tone={user.isActive ? 'up' : 'down'}>
          {user.isActive ? 'Active' : 'Inactive'}
        </AppText>
      </View>
      <View style={styles.rowLine}>
        <AppText variant="caption" tone="tertiary">
          Login ID
        </AppText>
        <AppText variant="label" weight="600" selectable style={styles.mono}>
          {user.loginId ?? '—'}
        </AppText>
        {user.kycStatus ? (
          <AppText variant="micro" weight="700" uppercase tone={KYC_TONE[user.kycStatus] ?? 'tertiary'} style={styles.kyc}>
            KYC {user.kycStatus.replace(/_/g, ' ')}
          </AppText>
        ) : null}
      </View>
      {contact ? (
        <AppText variant="caption" tone="secondary" numberOfLines={1}>
          {contact}
        </AppText>
      ) : null}
      <View style={styles.rowBottom}>
        <AppText variant="caption" tone="tertiary">
          {user.createdAt ? `Joined ${formatDate(user.createdAt)}` : ''}
        </AppText>
        <View style={styles.actions}>
          {onAddFunds ? <Button label="Add funds" size="sm" variant="secondary" onPress={onAddFunds} /> : null}
          <Button label="Reset password" size="sm" variant="secondary" onPress={onReset} />
        </View>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  controls: { padding: spacing.md },
  list: { padding: spacing.md, paddingTop: 0, gap: spacing.sm },
  emptyList: { flexGrow: 1 },
  more: { marginVertical: spacing.lg },
  flex: { flex: 1 },
  row: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, padding: spacing.md, gap: spacing.xs },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  rowLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  rowBottom: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: spacing.xs },
  mono: { fontFamily: MONO },
  kyc: { marginLeft: 'auto' },
  actions: { flexDirection: 'row', gap: spacing.xs },
});
