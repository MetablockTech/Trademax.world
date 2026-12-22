import React, { memo } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';

import { SearchIcon } from '@/components/common/MenuIcons';
import { AppText } from '@/components/common/Text';
import { radius, spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';

interface SearchFieldProps {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  /** The keyboard's search key — for a search the server runs (News), not one that filters as you type. */
  onSubmit?: (value: string) => void;
  autoFocus?: boolean;
  autoCapitalize?: 'none' | 'characters';
  testID?: string;
}

/**
 * One search box for every list that has one — News, Markets, the watchlist's
 * symbol picker — so the field, its icon and its clear button look the same
 * wherever a trader meets them.
 *
 * The clear (×) clears AND submits: on a server-side search an emptied field
 * that still shows the old results reads as the clear not having worked.
 */
export const SearchField = memo(function SearchField({
  value,
  onChange,
  placeholder,
  onSubmit,
  autoFocus = false,
  autoCapitalize = 'none',
  testID,
}: SearchFieldProps) {
  const { colors } = useTheme();
  return (
    <View style={[styles.box, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <SearchIcon color={colors.textTertiary} />
      <TextInput
        testID={testID}
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={colors.textTertiary}
        autoCapitalize={autoCapitalize}
        autoCorrect={false}
        autoFocus={autoFocus}
        returnKeyType="search"
        onSubmitEditing={() => onSubmit?.(value)}
        style={[styles.input, { color: colors.text }]}
      />
      {value ? (
        <Pressable
          onPress={() => {
            onChange('');
            onSubmit?.('');
          }}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel="Clear search"
        >
          <AppText variant="label" tone="tertiary">
            ×
          </AppText>
        </Pressable>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  box: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    minHeight: 40,
  },
  input: { flex: 1, paddingVertical: spacing.sm, fontSize: 14 },
});
