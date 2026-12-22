import React, { memo } from 'react';
import { StyleSheet, View } from 'react-native';

import { AppText } from '@/components/common/Text';
import { useTheme } from '@/hooks/useTheme';

/**
 * "Placed by: Desk" — an order the dealing desk placed for the trader (a
 * phone order), or a trade such an order opened or added to. The web shows
 * the same label (ExecutionBadge).
 */
export const DeskTag = memo(function DeskTag(): React.JSX.Element {
  const { colors } = useTheme();
  return (
    <View
      style={[styles.tag, { borderColor: colors.warning, backgroundColor: colors.warningSoft }]}
      accessibilityLabel="Placed by the dealing desk"
    >
      <AppText style={styles.text} tone="warning" weight="700" uppercase>
        Placed by: Desk
      </AppText>
    </View>
  );
});

/**
 * "Profit reversed" — the desk took this closed trade's profit back under the
 * broker's terms (jobbing, line trading, …). The amount and the reason are in
 * the trade's details.
 */
export const ProfitReversedTag = memo(function ProfitReversedTag(): React.JSX.Element {
  const { colors } = useTheme();
  return (
    <View
      style={[styles.tag, { borderColor: colors.down, backgroundColor: colors.downSoft }]}
      accessibilityLabel="Profit reversed"
    >
      <AppText style={styles.text} tone="down" weight="700" uppercase>
        Profit reversed
      </AppText>
    </View>
  );
});

const styles = StyleSheet.create({
  tag: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
    borderWidth: StyleSheet.hairlineWidth,
  },
  text: { fontSize: 9, letterSpacing: 0.3 },
});
