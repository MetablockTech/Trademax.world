import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React from 'react';
import { StyleSheet, View } from 'react-native';

import { ErrorBoundary } from '@/components/common/ErrorBoundary';
import {
  ChartsIcon,
  HistoryIcon,
  MoreIcon,
  QuotesIcon,
  TradeIcon,
} from '@/components/common/TabIcons';
import { AppText } from '@/components/common/Text';
import { fontSize, spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import { AlertsScreen } from '@/screens/alerts/AlertsScreen';
import { SignalsScreen } from '@/screens/signals/SignalsScreen';
import { ChartScreen } from '@/screens/charts/ChartScreen';
import { FundsScreen } from '@/screens/funds/FundsScreen';
import { HistoryScreen } from '@/screens/history/HistoryScreen';
import { AccountDetailScreen } from '@/screens/more/AccountDetailScreen';
import { BrokerCatalogueScreen } from '@/screens/brokers/BrokerCatalogueScreen';
import { BrokersScreen } from '@/screens/brokers/BrokersScreen';
import { ConnectBrokerScreen } from '@/screens/brokers/ConnectBrokerScreen';
import { MoreScreen } from '@/screens/more/MoreScreen';
import { SettingsScreen } from '@/screens/more/SettingsScreen';
import { CmsPageScreen } from '@/screens/cms/CmsPageScreen';
import { LegalScreen } from '@/screens/cms/LegalScreen';
import { FeedbackScreen } from '@/screens/feedback/FeedbackScreen';
import { HelpdeskScreen } from '@/screens/helpdesk/HelpdeskScreen';
import { FnoScreen } from '@/screens/markets/FnoScreen';
import { MarketsScreen } from '@/screens/markets/MarketsScreen';
import { OptionChainScreen } from '@/screens/markets/OptionChainScreen';
import { NewsArticleScreen } from '@/screens/news/NewsArticleScreen';
import { NewsScreen } from '@/screens/news/NewsScreen';
import { OrdersScreen } from '@/screens/orders/OrdersScreen';
import { PlansScreen } from '@/screens/plans/PlansScreen';
import { ReportsScreen } from '@/screens/reports/ReportsScreen';
import { ProfileScreen } from '@/screens/profile/ProfileScreen';
import { InstrumentDetailScreen } from '@/screens/quotes/InstrumentDetailScreen';
import { QuotesScreen } from '@/screens/quotes/QuotesScreen';
import { TradeScreen } from '@/screens/trade/TradeScreen';
import { WatchlistScreen } from '@/screens/watchlist/WatchlistScreen';
import { useAccountStore } from '@/store/accountStore';
import { usePositionsStore } from '@/store/positionsStore';
import { toNumber } from '@/utils/decimal';
import { formatSignedMoney } from '@/utils/format';

import type {
  ChartsStackParamList,
  HistoryStackParamList,
  MainTabParamList,
  MoreStackParamList,
  QuotesStackParamList,
  TradeStackParamList,
} from './types';

const Tab = createBottomTabNavigator<MainTabParamList>();
const QuotesStack = createNativeStackNavigator<QuotesStackParamList>();
const ChartsStack = createNativeStackNavigator<ChartsStackParamList>();
const TradeStack = createNativeStackNavigator<TradeStackParamList>();
const HistoryStack = createNativeStackNavigator<HistoryStackParamList>();
const MoreStack = createNativeStackNavigator<MoreStackParamList>();

const stackOptions = { headerShown: false } as const;

/**
 * Each tab is wrapped in its own error boundary.
 *
 * If the chart throws, the trader keeps Quotes, Trade and History — and
 * critically, keeps the ability to close a position. A single app-level
 * boundary would take the whole terminal down with one bad render.
 */
const withBoundary = (region: string, Component: React.ComponentType): React.ComponentType =>
  function Wrapped() {
    return (
      <ErrorBoundary region={region}>
        <Component />
      </ErrorBoundary>
    );
  };

// ── Stacks ───────────────────────────────────────────────────────────

const QuotesNavigator = (): React.JSX.Element => (
  <QuotesStack.Navigator screenOptions={stackOptions}>
    <QuotesStack.Screen name="QuotesList" component={QuotesScreen} />
    <QuotesStack.Screen name="InstrumentDetail" component={InstrumentDetailScreen} />
  </QuotesStack.Navigator>
);

/** Passes the route's symbol through to the chart. */
const ChartRoute = ({
  route,
}: NativeStackScreenProps<ChartsStackParamList, 'ChartView'>): React.JSX.Element => (
  <ChartScreen {...(route.params?.symbol ? { symbol: route.params.symbol } : {})} />
);

const ChartsNavigator = (): React.JSX.Element => (
  <ChartsStack.Navigator screenOptions={stackOptions}>
    <ChartsStack.Screen name="ChartView" component={ChartRoute} />
  </ChartsStack.Navigator>
);

const TradeNavigator = (): React.JSX.Element => (
  <TradeStack.Navigator screenOptions={stackOptions}>
    <TradeStack.Screen name="TradeOverview" component={TradeScreen} />
  </TradeStack.Navigator>
);

const HistoryNavigator = (): React.JSX.Element => (
  <HistoryStack.Navigator screenOptions={stackOptions}>
    <HistoryStack.Screen name="HistoryList" component={HistoryScreen} />
  </HistoryStack.Navigator>
);

const MoreNavigator = (): React.JSX.Element => (
  <MoreStack.Navigator screenOptions={stackOptions}>
    <MoreStack.Screen name="MoreMenu" component={MoreScreen} />
    <MoreStack.Screen name="Settings" component={SettingsScreen} />
    <MoreStack.Screen name="AccountDetail" component={AccountDetailScreen} />
    <MoreStack.Screen name="Brokers" component={BrokersScreen} />
    <MoreStack.Screen name="BrokerAccounts" component={BrokersScreen} />
    <MoreStack.Screen name="ConnectBroker" component={ConnectBrokerScreen} />
    <MoreStack.Screen name="BrokerCatalogue" component={BrokerCatalogueScreen} />
    {/* Deposit and Withdraw are views of the Funds hub now, as they are of
        the web's Wallet page — reached with { view: 'grow' | 'withdraw' }. */}
    <MoreStack.Screen name="Funds" component={FundsScreen} />
    <MoreStack.Screen name="Profile" component={ProfileScreen} />
    <MoreStack.Screen name="Alerts" component={AlertsScreen} />
    <MoreStack.Screen name="Signals" component={SignalsScreen} />
    <MoreStack.Screen name="Watchlist" component={WatchlistScreen} />
    <MoreStack.Screen name="Orders" component={OrdersScreen} />
    <MoreStack.Screen name="Plans" component={PlansScreen} />
    <MoreStack.Screen name="Helpdesk" component={HelpdeskScreen} />
    {/* The web pages that had no screen here (Phase 3 of mobile/docs/WEB-PARITY.md). */}
    <MoreStack.Screen name="News" component={NewsScreen} />
    <MoreStack.Screen name="NewsArticle" component={NewsArticleScreen} />
    <MoreStack.Screen name="Legal" component={LegalScreen} />
    <MoreStack.Screen name="CmsPage" component={CmsPageScreen} />
    <MoreStack.Screen name="Feedback" component={FeedbackScreen} />
    <MoreStack.Screen name="Reports" component={ReportsScreen} />
    <MoreStack.Screen name="Markets" component={MarketsScreen} />
    <MoreStack.Screen name="Fno" component={FnoScreen} />
    <MoreStack.Screen name="OptionChain" component={OptionChainScreen} />
  </MoreStack.Navigator>
);

// ── Tab bar ──────────────────────────────────────────────────────────

/**
 * One drawn icon per tab.
 *
 * These were text glyphs (⇅ ▮▯ ◈ ↺ ☰). A glyph renders at whatever weight the
 * device's font has for it — so the set came out uneven across Android and
 * iOS, and there was no way to thicken one without resizing the whole row.
 */
const TAB_ICON: Record<keyof MainTabParamList, React.ComponentType<{ color: string; focused?: boolean }>> = {
  Quotes: QuotesIcon,
  Charts: ChartsIcon,
  Trade: TradeIcon,
  History: HistoryIcon,
  More: MoreIcon,
};

const TabIcon = ({
  name,
  focused,
}: {
  name: keyof MainTabParamList;
  focused: boolean;
}): React.JSX.Element => {
  const { colors } = useTheme();
  const Icon = TAB_ICON[name];
  // White when selected, matching tabBarActiveTintColor — the icon and its
  // label sit together and must not be two different colours.
  return <Icon color={focused ? colors.text : colors.textTertiary} focused={focused} />;
};

/**
 * The Trade tab carries the live P&L as its label.
 *
 * It is the single number a trader checks most often, so putting it in
 * the tab bar means it is visible from every screen without navigating.
 */
const TradeTabLabel = ({ focused }: { focused: boolean }): React.JSX.Element => {
  const { colors } = useTheme();
  const positions = usePositionsStore((s) => s.positions);
  const currency = useAccountStore((s) => s.balance?.currency ?? 'USD');

  const total = positions.reduce((sum, p) => sum + toNumber(p.unrealizedPnl), 0);
  const hasPositions = positions.length > 0;

  // With no positions this is just the tab label, so it follows the tab
  // colours. With positions it is a P&L figure, and THAT stays green/red —
  // the one number on screen whose colour carries meaning.
  const color = !hasPositions
    ? focused
      ? colors.text
      : colors.textTertiary
    : total > 0
      ? colors.up
      : total < 0
        ? colors.down
        : colors.textSecondary;

  return (
    <View style={styles.tradeLabel}>
      {hasPositions ? (
        // A pill, not bare text: the number changes on every tick, and a
        // figure that widens and narrows against its neighbours makes the
        // whole bar twitch. The pill gives it a fixed frame to move inside.
        <View style={[styles.pnlPill, { backgroundColor: colors.surfaceSunken }]}>
          <AppText variant="micro" style={{ color }} weight="700" numeric numberOfLines={1}>
            {formatSignedMoney(total, currency)}
          </AppText>
        </View>
      ) : (
        <AppText variant="micro" style={{ color }} weight="600">
          Trade
        </AppText>
      )}
    </View>
  );
};

export const TabNavigator = (): React.JSX.Element => {
  const { colors } = useTheme();

  return (
    <Tab.Navigator
      screenOptions={({ route }) => ({
        headerShown: false,
        // White, not the accent blue. On a black bar the blue read as a
        // different UI element rather than as "this tab is selected", and the
        // label and its icon ended up two different colours.
        tabBarActiveTintColor: colors.text,
        tabBarInactiveTintColor: colors.textTertiary,
        tabBarStyle: {
          backgroundColor: colors.surface,
          borderTopColor: colors.border,
          borderTopWidth: StyleSheet.hairlineWidth,
          height: 58,
          paddingTop: spacing.xs,
          paddingBottom: spacing.xs,
        },
        // 700, matching the drawn icons. At 600 against a 2.2px stroke the
        // label read as the lighter half of the pair.
        tabBarLabelStyle: { fontSize: fontSize.micro, fontWeight: '700' },
        tabBarIconStyle: { marginTop: 2 },
        tabBarIcon: ({ focused }) => (
          <TabIcon name={route.name as keyof MainTabParamList} focused={focused} />
        ),
      })}
    >
      <Tab.Screen
        name="Quotes"
        component={withBoundary('quotes', QuotesNavigator)}
        options={{ tabBarLabel: 'Quotes' }}
      />
      <Tab.Screen
        name="Charts"
        component={withBoundary('charts', ChartsNavigator)}
        options={{ tabBarLabel: 'Charts' }}
      />
      <Tab.Screen
        name="Trade"
        component={withBoundary('trade', TradeNavigator)}
        options={{ tabBarLabel: TradeTabLabel }}
      />
      <Tab.Screen
        name="History"
        component={withBoundary('history', HistoryNavigator)}
        options={{ tabBarLabel: 'History' }}
      />
      {/* No button on the bar — the drawer is the way in. The route stays
          because the drawer reaches Funds, Settings, Broker accounts and the
          rest THROUGH this navigator; unregistering it would break every one
          of those links. (The Copy tab that used to sit before it went with
          Copy Trading, which is switched off on the server.) */}
      <Tab.Screen
        name="More"
        component={withBoundary('more', MoreNavigator)}
        options={{
          tabBarLabel: 'More',
          tabBarButton: () => null,
          tabBarItemStyle: { display: 'none' },
        }}
      />
    </Tab.Navigator>
  );
};

const styles = StyleSheet.create({
  tradeLabel: { alignItems: 'center', minWidth: 62 },
  pnlPill: {
    paddingHorizontal: 8,
    paddingVertical: 1,
    borderRadius: 999,
  },
});
