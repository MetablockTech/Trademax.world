import React, { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useColorScheme } from 'react-native';

import { buildTheme, type Theme, type ThemeMode } from '@/constants/theme';
import { useSettingsStore } from '@/store/settingsStore';
import { useSiteContentStore } from '@/store/siteContentStore';

/**
 * Theme access.
 *
 * DARK is the default now. A terminal is looked at for hours in a dim room,
 * and the app's own surfaces should not be the brightest thing in it.
 *
 * 'system' still follows the OS and a pinned preference still wins, so the
 * Settings toggle means what it says — this only changes what someone gets
 * before they have expressed a preference.
 *
 * The broker's brand colours (Footer Settings, via siteContentStore — cached
 * from the last launch, then refreshed) replace the accent in both modes;
 * market colours never change (constants/theme brandPalette).
 *
 * The resolved theme is memoised so the hundreds of components reading it do
 * not each rebuild a palette object.
 */
const ThemeContext = createContext<Theme>(buildTheme('dark'));

export const ThemeProvider = ({ children }: { children: ReactNode }): React.JSX.Element => {
  const preference = useSettingsStore((s) => s.themeMode);
  const system = useColorScheme();

  // 'system' means system. Tilting it toward dark would make the Settings
  // toggle lie — the app opens dark because that is the DEFAULT preference
  // (services/prefs.ts), not because this branch overrides the OS.
  const mode: ThemeMode = preference === 'system' ? (system === 'dark' ? 'dark' : 'light') : preference;

  // Primitives, so a refresh that brings the same colours re-renders nothing.
  const primary = useSiteContentStore((s) => s.brandColors.primary);
  const secondary = useSiteContentStore((s) => s.brandColors.secondary);

  const theme = useMemo(() => buildTheme(mode, { primary, secondary }), [mode, primary, secondary]);

  return <ThemeContext.Provider value={theme}>{children}</ThemeContext.Provider>;
};

export const useTheme = (): Theme => useContext(ThemeContext);

/**
 * Builds themed styles once per theme instead of once per render.
 *
 * `StyleSheet.create` is cheap but not free, and a quote row re-rendering
 * at tick frequency should not rebuild its stylesheet each time.
 */
export const useThemedStyles = <T,>(factory: (theme: Theme) => T): T => {
  const theme = useTheme();
  return useMemo(() => factory(theme), [theme, factory]);
};

/** The colour a directional number should take. */
export const useDirectionColor = (value: number | null | undefined): string => {
  const { colors } = useTheme();
  if (value === null || value === undefined || value === 0) return colors.text;
  return value > 0 ? colors.up : colors.down;
};
