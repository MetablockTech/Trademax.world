import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { IconButton } from '@/components/common/Button';
import { BackIcon } from '@/components/common/MenuIcons';
import { NumericField, Segmented, ToggleRow } from '@/components/common/Controls';
import { Banner } from '@/components/common/Feedback';
import { Header, Screen, SectionTitle } from '@/components/common/Screen';
import { AppText } from '@/components/common/Text';
import { spacing } from '@/constants/theme';
import type { ThemeMode } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import type { MoreStackParamList } from '@/navigation/types';
import { useSettingsStore } from '@/store/settingsStore';

type Props = NativeStackScreenProps<MoreStackParamList, 'Settings'>;

const THEME_OPTIONS: readonly { value: ThemeMode | 'system'; label: string }[] = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'System' },
];

export const SettingsScreen = ({ navigation }: Props): React.JSX.Element => {
  const { colors } = useTheme();

  const themeMode = useSettingsStore((s) => s.themeMode);
  const setThemeMode = useSettingsStore((s) => s.setThemeMode);
  const quickTrade = useSettingsStore((s) => s.quickTrade);
  const setQuickTrade = useSettingsStore((s) => s.setQuickTrade);
  const defaultVolume = useSettingsStore((s) => s.defaultVolume);
  const setDefaultVolume = useSettingsStore((s) => s.setDefaultVolume);
  const haptics = useSettingsStore((s) => s.haptics);
  const setHaptics = useSettingsStore((s) => s.setHaptics);
  const confirmClose = useSettingsStore((s) => s.confirmClose);
  const setConfirmClose = useSettingsStore((s) => s.setConfirmClose);

  return (
    <Screen sunken edges={['top']}>
      <Header
        title="Settings"
        left={
          <IconButton onPress={navigation.goBack} accessibilityLabel="Back">
            <BackIcon />
          </IconButton>
        }
      />

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <SectionTitle>Appearance</SectionTitle>
        <View style={[styles.block, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <Segmented options={THEME_OPTIONS} value={themeMode} onChange={setThemeMode} />
        </View>

        <SectionTitle>Trading</SectionTitle>
        <View style={[styles.block, styles.blockFlush, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <View style={styles.field}>
            <NumericField
              label="Default volume"
              value={defaultVolume}
              onChange={setDefaultVolume}
              suffix="lots"
              hint="Used by the order ticket, and by a tap on BUY or SELL."
            />
          </View>

          <ToggleRow
            label="Quick Trade"
            description="Skip the confirmation sheet inside the order ticket too."
            value={quickTrade}
            onChange={setQuickTrade}
          />

          <ToggleRow
            label="Confirm before closing"
            description="Ask before closing a position."
            value={confirmClose}
            onChange={setConfirmClose}
          />

          <ToggleRow
            label="Haptic feedback"
            description="Vibrate when an order is sent."
            value={haptics}
            onChange={setHaptics}
          />
        </View>

        {/* Stated unconditionally, not behind a toggle. One-tap trading is
            how the app behaves now, and a trader should read that here
            rather than discover it by filling an order they meant to
            configure. */}
        <View style={styles.warning}>
          <Banner
            message={`Tapping BUY or SELL places a market order for ${defaultVolume} straight away — no ticket, no confirmation. Hold the button instead to open the full ticket for a pending order, a stop loss or a target.`}
            tone="warning"
          />
        </View>

        <SectionTitle>About</SectionTitle>
        <View style={[styles.block, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <AppText variant="caption" tone="tertiary">
            Prices, balances, margin and order execution are provided by your broker. Figures marked
            EST are local estimates shown between updates and are never used for execution.
          </AppText>
        </View>
      </ScrollView>
    </Screen>
  );
};

const styles = StyleSheet.create({
  content: { paddingBottom: spacing.xxl },
  block: {
    marginHorizontal: spacing.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 6,
    padding: spacing.lg,
  },
  blockFlush: { padding: 0, overflow: 'hidden' },
  field: { padding: spacing.lg },
  warning: { paddingHorizontal: spacing.lg, paddingTop: spacing.md },
});
