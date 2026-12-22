import { createDrawerNavigator } from '@react-navigation/drawer';
import React from 'react';

import { DrawerContent } from './DrawerContent';
import { TabNavigator } from './TabNavigator';
import type { AppDrawerParamList } from './types';

const Drawer = createDrawerNavigator<AppDrawerParamList>();

/**
 * The app drawer, wrapped OUTSIDE the tabs.
 *
 * Putting it here rather than inside a tab is what makes it reachable from
 * every screen: the drawer sits above the tab navigator, so a screen pushed
 * three levels deep still has it as an ancestor and `DrawerActions.openDrawer()`
 * finds a handler. Nesting it under one tab would give that tab a menu and
 * leave the other four without one.
 *
 * It holds exactly one screen. The drawer is a menu, not a second place to put
 * routes — every destination it offers already belongs to a tab or a stack, and
 * registering them here as well would give each screen two identities and two
 * back behaviours.
 */
export const DrawerNavigator = (): React.JSX.Element => {
  return (
    <Drawer.Navigator
      drawerContent={(props) => <DrawerContent {...props} />}
      screenOptions={{
        headerShown: false,
        drawerType: 'front',
        // Swipe-to-open is off. A trading screen is covered in horizontal
        // gestures — the chart pans, the tabs swipe — and an edge swipe that
        // sometimes opens a menu instead of scrubbing a chart is the kind of
        // thing that gets noticed at the worst moment. The button is explicit.
        swipeEnabled: false,
        drawerStyle: {
          // Black, not the theme surface. DrawerContent paints its own black
          // panel; leaving this on the theme colour showed a white sliver at
          // the edges and behind the safe-area inset on a light theme.
          backgroundColor: '#000000',
          width: 300,
        },
        // Heavier now that the panel is black: a light scrim beside a black
        // panel reads as the screen having dimmed by accident.
        overlayColor: 'rgba(0,0,0,0.6)',
      }}
    >
      <Drawer.Screen name="Tabs" component={TabNavigator} />
    </Drawer.Navigator>
  );
};
