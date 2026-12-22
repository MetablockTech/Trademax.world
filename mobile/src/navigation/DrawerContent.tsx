import type { DrawerContentComponentProps } from '@react-navigation/drawer';
import { DrawerActions } from '@react-navigation/native';
import React, { useCallback, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useShallow } from 'zustand/react/shallow';

import { BrandLogo } from '@/components/common/BrandLogo';
import {
  AccountIcon,
  AlertIcon,
  BrokerIcon,
  FeedbackIcon,
  FundsIcon,
  LegalIcon,
  LogoutIcon,
  MarketsIcon,
  NewsIcon,
  OrdersIcon,
  PlansIcon,
  ProfileIcon,
  ReportsIcon,
  SettingsIcon,
  SupportIcon,
  SwitchIcon,
  WatchlistIcon,
} from '@/components/common/MenuIcons';
import { TradeIcon } from '@/components/common/TabIcons';
import { AppText } from '@/components/common/Text';
import { fontSize, radius, spacing } from '@/constants/theme';
import {
  selectBalance,
  selectSelectedAccount,
  useAccountStore,
} from '@/store/accountStore';
import { useAuthStore } from '@/store/authStore';
import { selectBrand, useSiteContentStore } from '@/store/siteContentStore';
import { loginIdOf, serverNameOf } from '@/utils/accountIdentity';
import { formatMoney } from '@/utils/format';

/**
 * The drawer's own palette — black, whatever the app theme is.
 *
 * It deliberately does NOT follow light/dark like the rest of the app. A menu
 * that slides over a chart has to read as a layer above the screen, and a white
 * panel over a white screen loses that edge completely.
 *
 * Because the theme's text colours assume the theme's surface, they cannot be
 * used here — on a light theme they would be near-black on black. They are
 * passed explicitly instead, which is why every row below sets a `style` colour
 * rather than a `tone`.
 *
 * Exported for the manager area's drawer, which is the same panel with fewer rows.
 */
export const INK = {
  bg: '#000000',
  /** Hairlines, at the opacity that still shows on pure black. */
  line: 'rgba(255,255,255,0.10)',
  text: '#FFFFFF',
  muted: 'rgba(255,255,255,0.55)',
  faint: 'rgba(255,255,255,0.34)',
  /** The pressed and selected wash. */
  wash: 'rgba(255,255,255,0.08)',
  danger: '#FF5A5F',
  /** MetaTrader's link blue — the only colour in a monochrome drawer. */
  accent: '#4C9AFF',
} as const;

/**
 * Where each drawer row goes.
 *
 * `tab` jumps to a bottom tab; `more` pushes a screen onto the More stack.
 * Split explicitly rather than inferred, because navigating to a stack screen
 * by name from a sibling tab silently does nothing — the name has to be
 * addressed through the navigator that owns it.
 */
type Destination =
  | { kind: 'tab'; tab: 'Quotes' | 'Charts' | 'Trade' | 'History' | 'More' }
  | {
      kind: 'more';
      screen:
        | 'Settings' | 'AccountDetail' | 'Brokers' | 'BrokerAccounts' | 'Funds'
        | 'Alerts' | 'Signals' | 'Plans' | 'Helpdesk' | 'Profile'
        | 'Markets' | 'Watchlist' | 'Orders' | 'News' | 'Reports'
        | 'Feedback' | 'Legal';
    };

interface DrawerItem {
  key: string;
  label: string;
  Icon: React.ComponentType<{ color: string }>;
  to: Destination;
}

interface DrawerSection {
  key: string;
  title: string;
  items: readonly DrawerItem[];
}

/**
 * The menu, grouped the way the web client's navigation groups the same
 * pages — trading, money, insight, then help and the account itself.
 *
 * Only destinations that EXIST are listed: a row that opens nothing is worse
 * than a row that is not there, because it reads as a broken feature rather
 * than an absent one. Every web page with a screen here has a row; the bottom
 * tabs (Quotes, Charts, Trade, History) are not repeated, except
 * Portfolio — it is where a session starts, and the drawer is often the first
 * thing opened.
 *
 * Portfolio reuses the TAB icon rather than getting a second drawing — a menu
 * row and the tab it lands on should look like one thing.
 */
const SECTIONS: readonly DrawerSection[] = [
  {
    key: 'trading',
    title: 'Trading',
    items: [
      { key: 'trade', label: 'Portfolio', Icon: TradeIcon, to: { kind: 'tab', tab: 'Trade' } },
      // The web's Explore: movers, sectors, F&O and the option chain.
      { key: 'markets', label: 'Markets', Icon: MarketsIcon, to: { kind: 'more', screen: 'Markets' } },
      { key: 'watchlist', label: 'Watchlist', Icon: WatchlistIcon, to: { kind: 'more', screen: 'Watchlist' } },
      { key: 'orders', label: 'Orders', Icon: OrdersIcon, to: { kind: 'more', screen: 'Orders' } },
      // The web's Broker Terminal: trade, portfolio and the linked accounts.
      // Hidden when an admin has switched the terminal off for this client, as
      // the web hides its nav entry.
      { key: 'brokers', label: 'Broker terminal', Icon: BrokerIcon, to: { kind: 'more', screen: 'Brokers' } },
    ],
  },
  {
    key: 'money',
    title: 'Money',
    items: [
      { key: 'funds', label: 'Funds', Icon: FundsIcon, to: { kind: 'more', screen: 'Funds' } },
      { key: 'plans', label: 'Plans & Pricing', Icon: PlansIcon, to: { kind: 'more', screen: 'Plans' } },
      { key: 'account', label: 'Account details', Icon: AccountIcon, to: { kind: 'more', screen: 'AccountDetail' } },
    ],
  },
  {
    key: 'insight',
    title: 'Insight',
    items: [
      // The research desk's Buy / Sell calls + technical analysis.
      { key: 'signals', label: 'Signals & Analysis', Icon: ReportsIcon, to: { kind: 'more', screen: 'Signals' } },
      { key: 'alerts', label: 'Price Alerts', Icon: AlertIcon, to: { kind: 'more', screen: 'Alerts' } },
      { key: 'news', label: 'News', Icon: NewsIcon, to: { kind: 'more', screen: 'News' } },
      { key: 'reports', label: 'Reports', Icon: ReportsIcon, to: { kind: 'more', screen: 'Reports' } },
    ],
  },
  {
    key: 'help',
    title: 'Help & account',
    items: [
      { key: 'helpdesk', label: 'Helpdesk', Icon: SupportIcon, to: { kind: 'more', screen: 'Helpdesk' } },
      { key: 'feedback', label: 'Feedback', Icon: FeedbackIcon, to: { kind: 'more', screen: 'Feedback' } },
      // The pages the admin lists in the web footer — terms, privacy, risk.
      { key: 'legal', label: 'Legal & info', Icon: LegalIcon, to: { kind: 'more', screen: 'Legal' } },
      { key: 'profile', label: 'Profile', Icon: ProfileIcon, to: { kind: 'more', screen: 'Profile' } },
      { key: 'settings', label: 'Settings', Icon: SettingsIcon, to: { kind: 'more', screen: 'Settings' } },
    ],
  },
];

export const DrawerContent = ({ navigation }: DrawerContentComponentProps): React.JSX.Element => {
  const insets = useSafeAreaInsets();

  const logout = useAuthStore((s) => s.logout);
  // The admin's brand (Footer Settings), not a name written into the app.
  const brand = useSiteContentStore(selectBrand);
  // The sign-in identity, MetaTrader-style: the Login ID the client signs in
  // with, and the "server" — the broker's brand, the same name the login
  // screen shows.
  const loginId = loginIdOf(useAuthStore((s) => s.user));
  const serverName = serverNameOf(brand.name);
  const brokerEnabled = useAuthStore((s) => s.user?.brokerTerminalEnabled) !== false;
  const sections = brokerEnabled
    ? SECTIONS
    : SECTIONS.map((sec) => ({ ...sec, items: sec.items.filter((item) => item.key !== 'brokers') }));

  const account = useAccountStore(selectSelectedAccount);
  const balance = useAccountStore(selectBalance);
  const accounts = useAccountStore(useShallow((s) => s.accounts));
  const selectAccount = useAccountStore((s) => s.select);

  const [switching, setSwitching] = useState(false);

  const close = useCallback(() => {
    navigation.dispatch(DrawerActions.closeDrawer());
  }, [navigation]);

  const go = useCallback(
    (to: Destination) => {
      // Navigate BEFORE closing, not after.
      //
      // Closing first meant the drawer played its full slide-out — a few
      // hundred milliseconds — and only then did the destination begin to
      // mount, so every tap felt like the app had hesitated. Navigating first
      // renders the screen underneath while the drawer is still on top, and
      // the slide-out reveals a page that is already there.
      if (to.kind === 'tab') {
        navigation.navigate('Tabs', { screen: to.tab });
      } else {
        // A screen on the More stack: address the tab first, then the screen
        // inside it. Navigating straight to 'Settings' from here would be a
        // no-op — the drawer's navigator has no route by that name.
        navigation.navigate('Tabs', { screen: 'More', params: { screen: to.screen } });
      }
      close();
    },
    [close, navigation],
  );

  const onPickAccount = useCallback(
    (id: string) => {
      selectAccount(id);
      setSwitching(false);
      close();
    },
    [close, selectAccount],
  );

  // Balance is a menu destination like any other — declared once so this row
  // and the Funds item cannot drift apart.
  const goToFunds = useCallback(() => {
    go({ kind: 'more', screen: 'Funds' });
  }, [go]);

  const onLogout = useCallback(() => {
    close();
    void logout();
  }, [close, logout]);

  const accountLine = account
    ? `${account.nickname ?? account.accountNumber}${account.accountType ? ` · ${account.accountType}` : ''}`
    : 'No account selected';

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <ScrollView contentContainerStyle={styles.scroll}>
        {/* A drawer that opens over a chart needs to say which app it belongs
            to before it says anything else. */}
        {/* ── Sized against MetaTrader's own drawer header ──────────────
            The identity block was set in the app's SMALLEST two sizes —
            12px over 10px — which is the scale used for table captions.
            MT5 sets the name at roughly 17sp over a 13sp account line,
            and the difference is not decoration: this block answers "whose
            account am I about to trade" and it has to be readable at a
            glance, one-handed, on a phone held at arm's length.

            Explicit lineHeights because the three lines stack: without
            them the default leading varies by platform and the block sits
            a few pixels differently on iOS and Android. */}
        <View style={styles.brand}>
          <BrandLogo variant="icon" height={42} />
          <View style={styles.rowText}>
            <AppText
              variant="heading"
              weight="700"
              style={[styles.brandName, { color: INK.text }]}
              numberOfLines={1}
            >
              {brand.name}
            </AppText>
            <AppText
              variant="body"
              style={[styles.brandSub, { color: INK.muted }]}
              numberOfLines={1}
            >
              {accountLine ?? 'Trading terminal'}
            </AppText>
            <AppText
              variant="caption"
              style={[styles.identity, { color: INK.muted }]}
              numberOfLines={1}
            >
              {`Login ID: ${loginId ?? '—'}`}
            </AppText>
            <AppText
              variant="caption"
              style={[styles.identity, { color: INK.muted }]}
              numberOfLines={1}
            >
              {`Server: ${serverName}`}
            </AppText>
            {/* MetaTrader puts this link directly under the account line,
                and it earns the place: linking a brokerage is the one
                setting a trader changes that decides where their orders
                actually go. Buried in a menu it reads as an afterthought. */}
            {brokerEnabled ? (
              <Pressable
                // The accounts alone — Trade and Portfolio are the Broker
                // Terminal's, not this link's.
                onPress={() => go({ kind: 'more', screen: 'BrokerAccounts' })}
                accessibilityRole="link"
                accessibilityLabel="Manage broker accounts"
              >
                <AppText variant="body" weight="600" style={styles.manageLink}>
                  Manage accounts
                </AppText>
              </Pressable>
            ) : null}
          </View>
        </View>

        {/* Switch account — collapsed to one line until tapped, because most
            traders have one account and a permanently expanded list would push
            the menu itself below the fold. */}
        <Pressable
          onPress={() => setSwitching((v) => !v)}
          android_ripple={{ color: INK.wash }}
          style={styles.row}
          accessibilityRole="button"
          accessibilityLabel="Switch account"
        >
          <SwitchIcon color={INK.muted} />
          <View style={styles.rowText}>
            <AppText variant="label" weight="600" style={{ color: INK.text }}>
              Switch account
            </AppText>
            <AppText variant="caption" style={{ color: INK.muted }} numberOfLines={1}>
              {accountLine}
            </AppText>
          </View>
          <AppText variant="caption" style={{ color: INK.faint }}>
            {switching ? '⌃' : '⌄'}
          </AppText>
        </Pressable>

        {switching
          ? accounts.map((a) => {
            const active = a.id === account?.id;
            return (
              <Pressable
                key={a.id}
                onPress={() => onPickAccount(a.id)}
                android_ripple={{ color: INK.wash }}
                style={[styles.accountRow, active ? styles.accountRowActive : null]}
              >
                <View style={styles.rowText}>
                  <AppText
                    variant="label"
                    weight={active ? '700' : '500'}
                    style={{ color: INK.text }}
                    numberOfLines={1}
                  >
                    {a.nickname ?? a.accountNumber}
                  </AppText>
                  <AppText variant="micro" style={{ color: INK.muted }}>
                    {a.accountType} · {a.baseCurrency}
                  </AppText>
                </View>
                {active ? (
                  <AppText variant="caption" weight="700" style={{ color: INK.text }}>
                    ✓
                  </AppText>
                ) : null}
              </Pressable>
            );
          })
          : null}

        {/* Balance opens Funds. A figure a trader is looking at is exactly when
            they want to act on it, and making them find the menu row below
            instead is a step for nothing. */}
        <Pressable
          onPress={goToFunds}
          android_ripple={{ color: INK.wash }}
          style={styles.row}
          accessibilityRole="button"
          accessibilityLabel="Funds"
        >
          <FundsIcon color={INK.muted} />
          <AppText variant="label" weight="600" style={[styles.rowText, { color: INK.text }]}>
            Balance
          </AppText>
          <AppText variant="label" numeric weight="700" style={{ color: INK.text }}>
            {balance ? formatMoney(balance.balance, balance.currency) : '—'}
          </AppText>
          <AppText variant="caption" style={{ color: INK.faint }}>
            ›
          </AppText>
        </Pressable>

        {sections.map((sec) => (
          <View key={sec.key} style={styles.menu}>
            <AppText variant="micro" weight="700" uppercase style={styles.sectionTitle}>
              {sec.title}
            </AppText>
            {sec.items.map((item) => (
              <Pressable
                key={item.key}
                onPress={() => go(item.to)}
                android_ripple={{ color: INK.wash }}
                style={[styles.row, styles.menuRow]}
                accessibilityRole="button"
              >
                <item.Icon color={INK.muted} />
                <AppText variant="heading" weight="600" style={[styles.rowText, { color: INK.text }]}>
                  {item.label}
                </AppText>
                <AppText variant="caption" style={{ color: INK.faint }}>
                  ›
                </AppText>
              </Pressable>
            ))}
          </View>
        ))}
      </ScrollView>

      {/* Pinned to the bottom edge, outside the scroller.

          Inside it, Log Out sat directly under the last menu row and moved
          with the list — so on a short drawer it was the next thing under a
          finger already travelling down the menu. At the bottom it is where
          it is looked for, and it is never adjacent to a destination. */}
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
    // Room below the mark before the menu starts. The identity block used to
    // sit in this space; with it gone the logo was butting straight into the
    // first row, which made the brand read as another menu item.
    paddingBottom: spacing.lg,
    marginBottom: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: INK.line,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: INK.line,
  },
  // Taller rows, and no divider under them — the gap below does that job
  // now. Keeping both left a hairline floating in the middle of empty
  // space, which reads as a rendering fault rather than as a separator.
  // Taller rows and more air beside the icon — MT5 gives each menu line
  // about 48px of height, which is also the smallest comfortable tap target.
  menuRow: { paddingVertical: spacing.lg + 2, gap: spacing.xl, borderBottomWidth: 0 },
  accountRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingLeft: spacing.xl,
    paddingRight: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: INK.line,
  },
  accountRowActive: { backgroundColor: INK.wash },
  rowText: { flex: 1, gap: 1 },
  brandName: { lineHeight: 21 },
  brandSub: { lineHeight: 17 },
  identity: { lineHeight: 16 },
  // The one blue thing in a monochrome drawer, so it reads as a link.
  // Sized a step below the name, a step above the account line — MT5 puts
  // it in the same relationship.
  manageLink: { color: INK.accent, fontSize: fontSize.medium, lineHeight: 20, paddingTop: 3 },
  // The destinations are unrelated to each other, so they are spaced apart
  // rather than run together as one block. The rows above — switch account,
  // balance — stay tight and ruled, because those belong to the account and
  // do read as one group.
  menu: { marginTop: spacing.md, gap: 2 },
  // A quiet label over each group — the faint ink, so it orders the menu
  // without competing with the rows.
  sectionTitle: {
    color: INK.faint,
    letterSpacing: 1,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    paddingBottom: spacing.xs,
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
