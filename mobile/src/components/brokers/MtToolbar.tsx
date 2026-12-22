import React, { type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { BackIcon } from '@/components/common/MenuIcons';
import { AppText } from '@/components/common/Text';

import type { MtInk } from './mtPalette';

/**
 * Measured off MetaTrader's own toolbar: the navigation glyph starts ~12pt
 * from the edge, the title ~44pt, and the right-hand icons sit 56pt apart.
 * The left control therefore occupies exactly 36pt after an 8pt inset —
 * DrawerButton is 32pt plus its 4pt margin, MtBackButton is 36pt.
 */
const INSET = 8;
const NAV_SLOT = 36;

/**
 * MetaTrader's toolbar: a navigation control, a LEFT-aligned title, and
 * icon buttons on the right — no border, no raised surface, the page's own
 * black. The shared Header centres its title on a raised bar, which is right
 * for the rest of the app and wrong for the two screens drawn to match
 * MetaTrader.
 */
export const MtToolbar = ({
  ink,
  left,
  title,
  children,
}: {
  ink: MtInk;
  left: ReactNode;
  title: string;
  /** The icon buttons, right to left as MetaTrader orders them. */
  children?: ReactNode;
}): React.JSX.Element => (
  <View style={styles.toolbar}>
    {left}
    <AppText style={[styles.title, { color: ink.text }]} numberOfLines={1}>
      {title}
    </AppText>
    {children}
  </View>
);

/** Back, with the arrow at the left of its slot so it lines up with the ☰ on Accounts. */
export const MtBackButton = ({
  ink,
  onPress,
}: {
  ink: MtInk;
  onPress: () => void;
}): React.JSX.Element => (
  <Pressable
    onPress={onPress}
    accessibilityRole="button"
    accessibilityLabel="Back"
    hitSlop={10}
    style={({ pressed }) => [styles.back, { opacity: pressed ? 0.5 : 1 }]}
  >
    <BackIcon color={ink.icon} />
  </Pressable>
);

export const MtToolbarButton = ({
  label,
  onPress,
  children,
}: {
  label: string;
  onPress: () => void;
  children: ReactNode;
}): React.JSX.Element => (
  <Pressable
    onPress={onPress}
    accessibilityRole="button"
    accessibilityLabel={label}
    hitSlop={6}
    style={({ pressed }) => [styles.button, { opacity: pressed ? 0.5 : 1 }]}
  >
    {children}
  </Pressable>
);

const styles = StyleSheet.create({
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 58,
    paddingLeft: INSET,
  },
  title: { flex: 1, fontSize: 21, fontWeight: '500' },
  back: { width: NAV_SLOT, height: 48, justifyContent: 'center', alignItems: 'flex-start' },
  button: {
    width: 56,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
