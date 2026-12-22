import { useFocusEffect } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { DrawerButton } from '@/components/common/DrawerButton';
import { Banner, LoadingView } from '@/components/common/Feedback';
import { KeyboardAvoider } from '@/components/common/KeyboardAvoider';
import { Screen } from '@/components/common/Screen';
import { AppText } from '@/components/common/Text';
import {
  BonusGlyph,
  DepositGlyph,
  DetailsGlyph,
  HistoryGlyph,
  MainWalletGlyph,
  MethodsGlyph,
  OverviewGlyph,
  TransferGlyph,
  WithdrawGlyph,
} from '@/components/funds/FundsIcons';
import { HelpLine, RecentTransactions } from '@/components/funds/RecentTransactions';
import { WithdrawalMethodsView } from '@/components/funds/WithdrawalMethods';
import { radius, spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import type { FundsView, MoreStackParamList } from '@/navigation/types';
import { useAccountStore } from '@/store/accountStore';
import { useWalletStore } from '@/store/walletStore';

import { AccountDetailsView } from './views/AccountDetailsView';
import { BonusWalletView } from './views/BonusWalletView';
import { DepositView } from './views/DepositView';
import { HistoryView } from './views/HistoryView';
import { MainWalletView } from './views/MainWalletView';
import type { FundsNav } from './views/nav';
import { OverviewView } from './views/OverviewView';
import { TransferView } from './views/TransferView';
import { WithdrawView } from './views/WithdrawView';

type Props = NativeStackScreenProps<MoreStackParamList, 'Funds'>;

type Glyph = React.ComponentType<{ color: string; size?: number }>;

/** The web Wallet's sidebar, item for item and in its order. */
const NAV_ITEMS: readonly { id: FundsView; label: string; Icon: Glyph }[] = [
  { id: 'details', label: 'Account Details', Icon: DetailsGlyph },
  { id: 'overview', label: 'Account Overview', Icon: OverviewGlyph },
  { id: 'grow', label: 'Deposit Funds', Icon: DepositGlyph },
  { id: 'withdraw', label: 'Withdraw Funds', Icon: WithdrawGlyph },
  { id: 'withdrawal-methods', label: 'Withdrawal Methods', Icon: MethodsGlyph },
  { id: 'transfer', label: 'Internal Transfer', Icon: TransferGlyph },
  { id: 'subscription', label: 'Main Wallet', Icon: MainWalletGlyph },
  { id: 'bonus', label: 'Bonus Wallet', Icon: BonusGlyph },
  { id: 'history', label: 'Transaction History', Icon: HistoryGlyph },
];

/**
 * Funds — the trader's money in one hub.
 *
 * A scrolling row of pills across the top opens each view: the account
 * details, the overview dashboard, the deposit and withdraw wizards, payout
 * methods, transfers, the Main and Bonus wallets, and the full history.
 *
 * Everything loads for EVERY account at once, and pulls to refresh. Under
 * every view but the Overview sits the Recent Transactions strip.
 */
export const FundsScreen = ({ navigation, route }: Props): React.JSX.Element => {
  const { colors, mode } = useTheme();
  const load = useWalletStore((s) => s.load);
  const loadMain = useWalletStore((s) => s.loadMain);
  const loadBonus = useWalletStore((s) => s.loadBonus);
  const loaded = useWalletStore((s) => s.loaded);
  const loading = useWalletStore((s) => s.loading);
  const refreshing = useWalletStore((s) => s.refreshing);
  const error = useWalletStore((s) => s.error);
  const loadAccounts = useAccountStore((s) => s.loadAccounts);

  const [view, setView] = useState<FundsView>(route.params?.view ?? 'overview');
  const [refreshKey, setRefreshKey] = useState(0);

  const scrollRef = useRef<ScrollView>(null);
  const pillsRef = useRef<ScrollView>(null);
  const pillX = useRef<Partial<Record<FundsView, number>>>({});

  // A deep link — "Deposit" from elsewhere — opens its view, once. The
  // param is cleared so coming back to Funds later does not reopen it.
  const deepView = route.params?.view;
  useEffect(() => {
    if (!deepView) return;
    setView(deepView);
    navigation.setParams({ view: undefined });
  }, [deepView, navigation]);

  // Fresh figures every time Funds comes into view — a trade closed on the
  // Trade tab has moved the balance since this screen last loaded.
  useFocusEffect(
    useCallback(() => {
      void load();
      void loadAccounts();
    }, [load, loadAccounts]),
  );

  // The web scrolls to the top when the view changes; the new view would
  // otherwise open wherever the old one was scrolled to.
  useEffect(() => {
    scrollRef.current?.scrollTo({ y: 0, animated: false });
    const x = pillX.current[view];
    if (x !== undefined) pillsRef.current?.scrollTo({ x: Math.max(0, x - spacing.xl), animated: true });
  }, [view]);

  const onRefresh = useCallback(() => {
    void load({ refresh: true });
    void loadAccounts();
    if (view === 'subscription') void loadMain();
    if (view === 'bonus') void loadBonus();
    setRefreshKey((k) => k + 1);
  }, [load, loadAccounts, loadBonus, loadMain, view]);

  const nav: FundsNav = useMemo(
    () => ({
      go: setView,
      openHelpdesk: () => navigation.navigate('Helpdesk'),
      openPlans: () => navigation.navigate('Plans'),
      openProfile: () => navigation.navigate('Profile'),
    }),
    [navigation],
  );

  const done = useCallback(() => setView('overview'), []);

  const content = ((): React.JSX.Element => {
    switch (view) {
      case 'details':
        return <AccountDetailsView nav={nav} />;
      case 'grow':
        return <DepositView nav={nav} onDone={done} />;
      case 'withdraw':
        return <WithdrawView nav={nav} onDone={done} />;
      case 'withdrawal-methods':
        return <WithdrawalMethodsView />;
      case 'transfer':
        return <TransferView />;
      case 'subscription':
        return <MainWalletView nav={nav} />;
      case 'bonus':
        return <BonusWalletView nav={nav} />;
      case 'history':
        return <HistoryView />;
      case 'overview':
      default:
        return <OverviewView nav={nav} refreshKey={refreshKey} />;
    }
  })();

  return (
    // The web's grey page under white cards, in light mode. On the black
    // theme the cards are the lifted surface, so the page stays black.
    <Screen sunken={mode === 'light'}>
      <View style={[styles.header,{ borderBottomColor: colors.border, backgroundColor: colors.bg }]}>
        <DrawerButton />
        <View style={styles.headerText}>
          <AppText variant="title">Funds</AppText>
          <AppText variant="caption" tone="tertiary">
            Wallet · deposit, withdraw, transfer and history
          </AppText>
        </View>
      </View>

      <View style={[styles.navWrap, { borderBottomColor: colors.border, backgroundColor: colors.bg }]}>
        <ScrollView
          ref={pillsRef}
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.nav}
        >
          {NAV_ITEMS.map(({ id, label, Icon }) => {
            const active = id === view;
            return (
              <Pressable
                key={id}
                onPress={() => setView(id)}
                onLayout={(e) => {
                  pillX.current[id] = e.nativeEvent.layout.x;
                }}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                style={({ pressed }) => [
                  styles.pill,
                  {
                    backgroundColor: active ? colors.accentSoft : pressed ? colors.surfaceSunken : 'transparent',
                    borderColor: active ? colors.accent : colors.border,
                  },
                ]}
              >
                <Icon color={active ? colors.accent : colors.textTertiary} size={15} />
                <AppText variant="label" weight={active ? '700' : '500'} tone={active ? 'accent' : 'secondary'} numberOfLines={1}>
                  {label}
                </AppText>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      <KeyboardAvoider>
        <ScrollView
          ref={scrollRef}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} />}
        >
          {/* The balances failed; everything below may still be from a good
              earlier read, so the error is a strip rather than a takeover. */}
          {error ? <Banner message={error.message} tone="danger" /> : null}

          {loading && !loaded ? <LoadingView label="Loading wallet" /> : content}

          {view !== 'overview' && loaded ? (
            <>
              <RecentTransactions onViewAll={view !== 'history' ? () => setView('history') : undefined} />
              <HelpLine onChat={nav.openHelpdesk} />
            </>
          ) : null}
        </ScrollView>
      </KeyboardAvoider>
    </Screen>
  );
};

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.lg,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerText: { flex: 1 },
  navWrap: { borderBottomWidth: StyleSheet.hairlineWidth },
  nav: { paddingHorizontal: spacing.lg, paddingVertical: spacing.md, gap: spacing.sm },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderRadius: radius.pill,
    borderWidth: 1,
  },
  content: { padding: spacing.lg, gap: spacing.lg, paddingBottom: spacing.xxl * 2 },
});
