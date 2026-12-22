import { DrawerActions, useNavigation } from '@react-navigation/native';
import React, { memo, useCallback } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';

/**
 * The hamburger that opens the app drawer, for the top-left of any screen.
 *
 * It dispatches rather than calling `navigation.openDrawer()`: every screen in
 * this app sits several navigators deep (drawer → tabs → stack), and only the
 * drawer's own child gets that method. `DrawerActions.openDrawer()` is a plain
 * action, so React Navigation walks it up the tree until something handles it —
 * which means this component works identically on a tab root, a pushed stack
 * screen and a modal, with no prop threading and no `getParent()` chain that
 * breaks the moment a navigator is inserted above it.
 *
 * Deliberately not an icon font: the app ships no icon set, and three bars is
 * the one glyph every trader already reads as "menu".
 */
export const DrawerButton = memo(function DrawerButton({
  color,
  wide = false,
}: {
  /** Bar colour. Defaults to the secondary text colour. */
  color?: string;
  /** MetaTrader's larger, heavier bars, for a screen drawn to match it. */
  wide?: boolean;
} = {}): React.JSX.Element {
  const navigation = useNavigation();
  const { colors } = useTheme();

  const open = useCallback(() => {
    navigation.dispatch(DrawerActions.openDrawer());
  }, [navigation]);

  return (
    <Pressable
      onPress={open}
      accessibilityRole="button"
      accessibilityLabel="Open menu"
      // A 44pt target: the bars themselves are 18pt wide and would otherwise
      // be a miss half the time at the very edge of the screen.
      hitSlop={12}
      style={styles.button}
    >
      <View style={[styles.bars, wide ? styles.barsWide : null]}>
        {[0, 1, 2].map((i) => (
          <View
            key={i}
            style={[
              styles.bar,
              wide ? styles.barWide : null,
              { backgroundColor: color ?? colors.textSecondary },
            ]}
          />
        ))}
      </View>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  button: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: spacing.xs,
  },
  bars: {
    width: 18,
    gap: 4,
  },
  bar: {
    height: 2,
    borderRadius: 1,
  },
  barsWide: { width: 22, gap: 5 },
  barWide: { height: 2.4, borderRadius: 1.2 },
});
