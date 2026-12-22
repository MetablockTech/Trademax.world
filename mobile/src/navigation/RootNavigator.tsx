import {
  DarkTheme,
  DefaultTheme,
  NavigationContainer,
  type LinkingOptions,
  type Theme as NavTheme,
} from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import React, { useEffect, useMemo } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { LoadingView } from '@/components/common/Feedback';
import { APP_LINK_PREFIX } from '@/constants/brand';
import { useReconciliation } from '@/hooks/useReconciliation';
import { useTheme } from '@/hooks/useTheme';
import { ForgotPasswordScreen } from '@/screens/auth/ForgotPasswordScreen';
import { LoginScreen } from '@/screens/auth/LoginScreen';
import { RegisterScreen } from '@/screens/auth/RegisterScreen';
import { ResetPasswordScreen } from '@/screens/auth/ResetPasswordScreen';
import { SetNewPasswordScreen } from '@/screens/auth/SetNewPasswordScreen';
import { VerifyEmailScreen } from '@/screens/auth/VerifyEmailScreen';
import { GlobalAlertPopup } from '@/components/alerts/GlobalAlertPopup';
import { ToastHost } from '@/components/common/ToastHost';
import { OrderTicketScreen } from '@/screens/trade/OrderTicketScreen';
import { useAccountStore } from '@/store/accountStore';
import { selectMustChangePassword, selectRole, useAuthStore } from '@/store/authStore';
import { resetSessionStores } from '@/store/sessionReset';
import { useInstrumentsStore } from '@/store/instrumentsStore';
import { useSettingsStore } from '@/store/settingsStore';
import { startFxPersistence } from '@/services/fxPersist';
import { useSiteContentStore } from '@/store/siteContentStore';
import { isManagerRole } from '@/utils/roles';
import { startMarketData, stopMarketData } from '@/websocket/marketData';

import { DrawerNavigator } from './DrawerNavigator';
import { ManagerNavigator } from './ManagerNavigator';
import type { AuthStackParamList, PasswordGateParamList, RootStackParamList } from './types';

const RootStack = createNativeStackNavigator<RootStackParamList>();
const AuthStack = createNativeStackNavigator<AuthStackParamList>();

const GateStack = createNativeStackNavigator<PasswordGateParamList>();

/**
 * The only screen a signed-in account with a desk-issued password gets
 * (`mustChangePassword` — the server refuses everything else with 403
 * PASSWORD_CHANGE_REQUIRED). Nothing of the trader terminal or the manager
 * area mounts behind it: no market data, no accounts, no alerts.
 */
const PasswordGateNavigator = (): React.JSX.Element => (
  <GateStack.Navigator screenOptions={{ headerShown: false, gestureEnabled: false }}>
    <GateStack.Screen name="SetNewPassword" component={SetNewPasswordScreen} />
  </GateStack.Navigator>
);

const AuthNavigator = (): React.JSX.Element => (
  <AuthStack.Navigator screenOptions={{ headerShown: false }}>
    <AuthStack.Screen name="Login" component={LoginScreen} />
    {/* The web's sign-up and reset pages (Phase 4 of mobile/docs/WEB-PARITY.md). */}
    <AuthStack.Screen name="Register" component={RegisterScreen} />
    <AuthStack.Screen name="ForgotPassword" component={ForgotPasswordScreen} />
    <AuthStack.Screen name="ResetPassword" component={ResetPasswordScreen} />
    <AuthStack.Screen name="VerifyEmail" component={VerifyEmailScreen} />
  </AuthStack.Navigator>
);

/**
 * Links into the app — forexmt5://<path>. Only the signed-out flows an email
 * or a partner's link can start are mapped; the in-app pages are reached
 * from inside the app (utils/webRoutes).
 *
 * The two navigators are swapped by sign-in state, and React Navigation
 * resolves a link against whichever is mounted. Every name here sits at the
 * root of the sign-in stack, and VerifyEmail at the root of BOTH — so a
 * verification link works signed in or out, and a sign-up or reset link
 * opened while signed in simply lands on the app as it is.
 *
 * Query strings become params: forexmt5://verify-email?token=… → { token }.
 */
const LINKING: LinkingOptions<ReactNavigation.RootParamList> = {
  // The build's own scheme (a white-label broker's app has its own).
  prefixes: [APP_LINK_PREFIX],
  config: {
    screens: {
      Login: 'login',
      Register: 'register',
      ForgotPassword: 'forgot-password',
      ResetPassword: 'reset-password',
      VerifyEmail: 'verify-email',
    } as never,
  },
};

/**
 * The authenticated shell.
 *
 * Everything that must run for the whole signed-in session starts here,
 * once: the market data connection, the account load, and the
 * reconciliation loop. Mounting them at this level rather than per screen
 * is what guarantees a single socket and one reconciliation authority.
 */
const AuthenticatedApp = (): React.JSX.Element => {
  const loadAccounts = useAccountStore((s) => s.loadAccounts);
  const loadInstruments = useInstrumentsStore((s) => s.load);

  // Owns reconnection, staleness and reconciliation for the whole session.
  useReconciliation();

  useEffect(() => {
    startMarketData();
    void loadAccounts();
    void loadInstruments();

    return () => {
      stopMarketData();
    };
  }, [loadAccounts, loadInstruments]);

  return (
    <RootStack.Navigator screenOptions={{ headerShown: false }}>
      {/* The drawer wraps the tabs rather than sitting inside one, so the
          menu is reachable from every screen — including a stack screen
          pushed three levels deep. */}
      <RootStack.Screen name="Main" component={DrawerNavigator} />
      <RootStack.Screen
        name="OrderTicket"
        component={OrderTicketScreen}
        options={{
          presentation: 'modal',
          animation: 'slide_from_bottom',
          // Gesture dismissal is off: a half-finished order ticket should
          // close because the trader chose to, not because they swiped
          // while reaching for the volume stepper.
          gestureEnabled: false,
        }}
      />
      {/* A verification link tapped while signed in: over the app, not
          instead of it. */}
      <RootStack.Screen name="VerifyEmail" component={VerifyEmailScreen} options={{ presentation: 'modal' }} />
    </RootStack.Navigator>
  );
};

export const RootNavigator = (): React.JSX.Element => {
  const theme = useTheme();
  const status = useAuthStore((s) => s.status);
  const restore = useAuthStore((s) => s.restore);
  // A MANAGER has no trading account: they get the manager area (My Users),
  // never the terminal. Every other role keeps the app as it was.
  const manager = isManagerRole(useAuthStore(selectRole));
  // A desk-issued password (trader and manager alike): "Set a new password"
  // before anything else — at sign-in, at launch with a saved session, or the
  // moment any request is refused with 403 PASSWORD_CHANGE_REQUIRED.
  const mustChangePassword = useAuthStore(selectMustChangePassword);

  /**
   * Wipe the previous session the moment it ends.
   *
   * logout() clears the token vault and the disk caches, but the zustand
   * stores live in memory and were surviving it: sign out, sign in as someone
   * else, and the app still held the PREVIOUS trader's positions, balances,
   * ledger and linked brokers until each store happened to refetch.
   *
   * Done here rather than inside logout() because it must also cover an
   * EXPIRED session — a token that dies mid-use leaves exactly the same data
   * behind and never calls logout at all.
   */
  useEffect(() => {
    if (status === 'unauthenticated' || status === 'expired') resetSessionStores();
  }, [status]);

  // Preferences are read before first paint so the app never renders in
  // the wrong theme and then snaps to the right one.
  const settingsHydrated = useSettingsStore((s) => s.hydrated);
  const hydrateSettings = useSettingsStore((s) => s.hydrate);

  useEffect(() => {
    void restore();
  }, [restore]);

  // The admin's brand and service times: what this device saved last time at
  // once, then the server's — signed in or not, since the sign-in screen
  // shows the brand too.
  useEffect(() => {
    const site = useSiteContentStore.getState();
    void site.hydrate().then(() => useSiteContentStore.getState().refresh());
    // The last real USD→INR rate, for a launch that cannot reach the server.
    void startFxPersistence();
  }, []);

  useEffect(() => {
    if (!settingsHydrated) void hydrateSettings();
  }, [settingsHydrated, hydrateSettings]);

  const navTheme: NavTheme = useMemo(() => {
    const base = theme.mode === 'dark' ? DarkTheme : DefaultTheme;
    return {
      ...base,
      colors: {
        ...base.colors,
        primary: theme.colors.accent,
        background: theme.colors.bg,
        card: theme.colors.surface,
        text: theme.colors.text,
        border: theme.colors.border,
        notification: theme.colors.accent,
      },
    };
  }, [theme]);

  // Session restore reads the Keychain, so hold the UI rather than
  // flashing the login screen at a trader who is already signed in.
  if (status === 'restoring' || !settingsHydrated) {
    return (
      <View style={[styles.splash, { backgroundColor: theme.colors.bg }]}>
        <ActivityIndicator color={theme.colors.accent} />
      </View>
    );
  }

  return (
    <NavigationContainer theme={navTheme} linking={LINKING} fallback={<LoadingView />}>
      {status !== 'authenticated' ? (
        <AuthNavigator />
      ) : mustChangePassword ? (
        <PasswordGateNavigator />
      ) : manager ? (
        <ManagerNavigator />
      ) : (
        <AuthenticatedApp />
      )}
      {/* Outside the navigator on purpose. The order ticket unmounts the
          moment it submits and a one-click trade opens no screen at all,
          so a toast owned by any screen would vanish before it could be
          read. Here it outlives whatever caused it. */}
      {status === 'authenticated' ? <ToastHost /> : null}
      {/* The admin's announcements, over everything (web: GlobalAlertPopup).
          Over the manager area too — the admin console shows a manager the
          same pending list. With no socket there, it is read on the minute
          and on return to the foreground. */}
      {status === 'authenticated' && !mustChangePassword ? <GlobalAlertPopup /> : null}
    </NavigationContainer>
  );
};

const styles = StyleSheet.create({
  splash: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
