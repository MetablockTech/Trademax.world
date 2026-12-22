import React, { memo } from 'react';
import { StyleSheet, View } from 'react-native';

import { Banner } from '@/components/common/Feedback';
import { spacing } from '@/constants/theme';
import { symbolCountHint } from '@/utils/symbolCount';

/**
 * The 15–20 symbols advice, shown in Quotes and in Add symbol once the list
 * runs past 20. Non-blocking: it sits above the list and nothing is disabled.
 */
export const SymbolCountHint = memo(function SymbolCountHint({ count }: { count: number }) {
  const hint = symbolCountHint(count);
  if (!hint) return null;
  return (
    <View style={styles.wrap} accessibilityRole="text">
      <Banner message={hint} tone="info" />
    </View>
  );
});

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: spacing.md, paddingTop: spacing.sm },
});
