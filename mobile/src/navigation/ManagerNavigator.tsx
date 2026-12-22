import { createDrawerNavigator } from '@react-navigation/drawer';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import React from 'react';

import { VerifyEmailScreen } from '@/screens/auth/VerifyEmailScreen';
import { AddClientFundsScreen } from '@/screens/manager/AddClientFundsScreen';
import { ManagerAccountScreen } from '@/screens/manager/ManagerAccountScreen';
import { MyUsersScreen } from '@/screens/manager/MyUsersScreen';
import { NewClientScreen } from '@/screens/manager/NewClientScreen';
import { ResetClientPasswordScreen } from '@/screens/manager/ResetClientPasswordScreen';

import { ManagerDrawerContent } from './ManagerDrawerContent';
import type { ManagerDrawerParamList, ManagerRootStackParamList, ManagerStackParamList } from './types';

const Root = createNativeStackNavigator<ManagerRootStackParamList>();
const Drawer = createDrawerNavigator<ManagerDrawerParamList>();
const Stack = createNativeStackNavigator<ManagerStackParamList>();

const ManagerStack = (): React.JSX.Element => (
  <Stack.Navigator screenOptions={{ headerShown: false }}>
    <Stack.Screen name="MyUsers" component={MyUsersScreen} />
    <Stack.Screen name="NewClient" component={NewClientScreen} />
    <Stack.Screen name="ResetClientPassword" component={ResetClientPasswordScreen} />
    <Stack.Screen name="AddClientFunds" component={AddClientFundsScreen} />
    <Stack.Screen name="ManagerAccount" component={ManagerAccountScreen} />
  </Stack.Navigator>
);

/** The trader drawer's settings (DrawerNavigator) — same panel, same reasons. */
const ManagerDrawer = (): React.JSX.Element => (
  <Drawer.Navigator
    drawerContent={(props) => <ManagerDrawerContent {...props} />}
    screenOptions={{
      headerShown: false,
      drawerType: 'front',
      swipeEnabled: false,
      drawerStyle: { backgroundColor: '#000000', width: 300 },
      overlayColor: 'rgba(0,0,0,0.6)',
    }}
  >
    <Drawer.Screen name="ManagerHome" component={ManagerStack} />
  </Drawer.Navigator>
);

/**
 * The signed-in app for a MANAGER (RootNavigator chooses it by role).
 *
 * Deliberately NOT the trader's AuthenticatedApp: that shell opens the
 * market-data socket, loads trading accounts and runs the reconciliation loop
 * for whoever is signed in — for a manager, who has no trading account, that
 * is an empty terminal waiting on data that will never come. Nothing here
 * touches the trading stores, so none of that starts.
 *
 * VerifyEmail sits at the root as it does in the trader shell, so an email
 * link opened while signed in works here too.
 */
export const ManagerNavigator = (): React.JSX.Element => (
  <Root.Navigator screenOptions={{ headerShown: false }}>
    <Root.Screen name="Main" component={ManagerDrawer} />
    <Root.Screen name="VerifyEmail" component={VerifyEmailScreen} options={{ presentation: 'modal' }} />
  </Root.Navigator>
);
