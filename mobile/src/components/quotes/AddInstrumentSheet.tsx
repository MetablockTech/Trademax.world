import React, { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, Pressable, StyleSheet, TextInput, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { IconButton } from '@/components/common/Button';
import { BackIcon } from '@/components/common/MenuIcons';
import { EmptyState } from '@/components/common/Feedback';
import { Header, Screen } from '@/components/common/Screen';
import { AppText } from '@/components/common/Text';
import { SymbolCountHint } from '@/components/quotes/SymbolCountHint';
import { CATEGORY_LABEL, type InstrumentCategory } from '@/constants/trading';
import { radius, spacing } from '@/constants/theme';
import { useFavourites } from '@/hooks/useFavourites';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { useTheme } from '@/hooks/useTheme';
import { useInstrumentsStore } from '@/store/instrumentsStore';
import type { Instrument } from '@/types/market';

/** The amber a terminal uses for a symbol folder. */
const FOLDER = '#F2B33D';

const FolderIcon = memo(function FolderIcon() {
  return (
    <Svg width={22} height={22} viewBox="0 0 24 24">
      <Path
        d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.2l1.8 2h9A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5v-11z"
        fill={FOLDER}
      />
    </Svg>
  );
});

const HomeIcon = memo(function HomeIcon({ color }: { color: string }) {
  return (
    <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
      <Path
        d="M4 10.5L12 4l8 6.5V19a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-8.5z"
        stroke={color}
        strokeWidth={1.8}
        strokeLinejoin="round"
      />
    </Svg>
  );
});

/**
 * The catalogue, for putting instruments ON the watchlist.
 *
 * Browsed as FOLDERS rather than one flat list. The catalogue runs to hundreds
 * of symbols across five very different markets, and a trader after a currency
 * pair should not scroll past sixty single stocks to reach it. Each folder
 * carries how many of its symbols are already on the list, which is the one
 * number that says whether it is worth opening.
 *
 * Search cuts across every folder, because someone typing a symbol knows what
 * they want and should not have to know which market it files under. Two
 * characters, then it goes to the SERVER — the catalogue is larger than what
 * the app holds in memory, so a local filter would quietly fail to find
 * instruments that exist.
 */
export const AddInstrumentSheet = memo(function AddInstrumentSheet({
  onClose,
}: {
  onClose: () => void;
}): React.JSX.Element {
  const { colors } = useTheme();

  const symbols = useInstrumentsStore((s) => s.symbols);
  const bySymbol = useInstrumentsStore((s) => s.bySymbol);
  const search = useInstrumentsStore((s) => s.search);
  const searchResults = useInstrumentsStore((s) => s.searchResults);

  // The server's Favorites — what the Quotes tab lists.
  const { symbols: favourites, toggle: toggleFavourite } = useFavourites();

  const [query, setQuery] = useState('');
  const [folder, setFolder] = useState<InstrumentCategory | null>(null);
  const debounced = useDebouncedValue(query, 300);
  const searching = debounced.trim().length >= 2;

  useEffect(() => {
    if (searching) void search(debounced);
  }, [debounced, search, searching]);

  const all = useMemo(
    (): Instrument[] =>
      symbols.map((symbol) => bySymbol[symbol]).filter((i): i is Instrument => Boolean(i)),
    [bySymbol, symbols],
  );

  const favouriteSet = useMemo(() => new Set(favourites), [favourites]);

  /**
   * One row per category that actually HAS instruments.
   *
   * An empty folder is worse than no folder — it opens onto nothing and reads
   * as a broken catalogue rather than an unstocked market.
   */
  const folders = useMemo(() => {
    const counts = new Map<InstrumentCategory, { total: number; picked: number }>();
    for (const instrument of all) {
      const key = instrument.category as InstrumentCategory;
      const entry = counts.get(key) ?? { total: 0, picked: 0 };
      entry.total += 1;
      if (favouriteSet.has(instrument.symbol)) entry.picked += 1;
      counts.set(key, entry);
    }
    return [...counts.entries()]
      .map(([category, c]) => ({ category, ...c }))
      .sort((a, b) => (CATEGORY_LABEL[a.category] ?? a.category).localeCompare(CATEGORY_LABEL[b.category] ?? b.category));
  }, [all, favouriteSet]);

  const rows = useMemo((): Instrument[] => {
    if (searching) return searchResults;
    if (!folder) return [];
    return all
      .filter((i) => i.category === folder)
      .sort((a, b) => a.symbol.localeCompare(b.symbol));
  }, [all, folder, searchResults, searching]);

  const renderSymbol = useCallback(
    ({ item }: { item: Instrument }) => {
      const on = favouriteSet.has(item.symbol);
      return (
        <Pressable
          // Toggles rather than only adding, so a mistake can be undone from
          // the same row instead of a trip to the editor.
          onPress={() => void toggleFavourite(item.symbol)}
          android_ripple={{ color: colors.surfaceSunken }}
          style={[styles.row, { borderBottomColor: colors.border }]}
          accessibilityRole="button"
          accessibilityLabel={`${on ? 'Remove' : 'Add'} ${item.symbol}`}
        >
          <View style={styles.rowText}>
            <AppText variant="heading" weight="500" numberOfLines={1}>
              {item.symbol}
            </AppText>
            <AppText variant="caption" tone="tertiary" numberOfLines={1}>
              {item.name}
            </AppText>
          </View>

          <View
            style={[
              styles.badge,
              {
                borderColor: on ? colors.accent : colors.border,
                backgroundColor: on ? colors.accentSoft : 'transparent',
              },
            ]}
          >
            <AppText variant="micro" weight="700" tone={on ? 'accent' : 'tertiary'} uppercase>
              {on ? 'Added' : 'Add'}
            </AppText>
          </View>
        </Pressable>
      );
    },
    [colors, favouriteSet, toggleFavourite],
  );

  const renderFolder = useCallback(
    ({ item }: { item: { category: InstrumentCategory; total: number; picked: number } }) => (
      <Pressable
        onPress={() => setFolder(item.category)}
        android_ripple={{ color: colors.surfaceSunken }}
        style={[styles.row, { borderBottomColor: colors.border }]}
        accessibilityRole="button"
        accessibilityLabel={`${CATEGORY_LABEL[item.category]}, ${item.picked} of ${item.total} added`}
      >
        <FolderIcon />
        <AppText variant="heading" weight="500" style={styles.folderName} numberOfLines={1}>
          {CATEGORY_LABEL[item.category] ?? item.category}
        </AppText>
        {/* picked/total — the one number that says whether opening it is
            worth the tap. */}
        <AppText variant="body" tone={item.picked > 0 ? 'secondary' : 'tertiary'} numeric>
          {item.picked}/{item.total}
        </AppText>
      </Pressable>
    ),
    [colors],
  );

  // Back steps OUT of a folder first, and only then closes. Closing from
  // inside a folder would throw away where someone had navigated to.
  const goBack = useCallback(() => {
    if (folder && !searching) setFolder(null);
    else onClose();
  }, [folder, onClose, searching]);

  const title = searching
    ? 'Search results'
    : folder
      ? (CATEGORY_LABEL[folder] ?? folder)
      : 'Add symbol';

  return (
    <Screen sunken edges={['top']}>
      <Header
        title={title}
        subtitle={`${favourites.length} on your watchlist`}
        left={
          <IconButton onPress={goBack} accessibilityLabel="Back">
            <BackIcon />
          </IconButton>
        }
      />

      <View style={[styles.searchWrap, { borderBottomColor: colors.border }]}>
        <AppText style={[styles.searchIcon, { color: colors.textTertiary }]}>⌕</AppText>
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Find symbols"
          placeholderTextColor={colors.textTertiary}
          autoCapitalize="characters"
          autoCorrect={false}
          style={[styles.search, { color: colors.text }]}
        />
        {query.length > 0 ? (
          <Pressable onPress={() => setQuery('')} hitSlop={10} accessibilityLabel="Clear search">
            <AppText variant="heading" tone="tertiary">
              ×
            </AppText>
          </Pressable>
        ) : null}
      </View>

      {/* Past 20 symbols: the 15–20 advice. Adding is never blocked. */}
      <SymbolCountHint count={favourites.length} />

      {/* Home, shown only when there is somewhere to go back to. */}
      {folder && !searching ? (
        <Pressable
          onPress={() => setFolder(null)}
          android_ripple={{ color: colors.surfaceSunken }}
          style={[styles.homeRow, { borderBottomColor: colors.border }]}
          accessibilityRole="button"
          accessibilityLabel="All folders"
        >
          <HomeIcon color={colors.textSecondary} />
        </Pressable>
      ) : null}

      {!searching && !folder ? (
        <FlatList
          data={folders}
          keyExtractor={(f) => f.category}
          renderItem={renderFolder}
          ListEmptyComponent={
            <EmptyState
              title="No instruments"
              message="The catalogue has not loaded yet. Pull down on Quotes to refresh."
            />
          }
          contentContainerStyle={folders.length === 0 ? styles.empty : undefined}
        />
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(i) => i.symbol}
          renderItem={renderSymbol}
          keyboardShouldPersistTaps="handled"
          initialNumToRender={14}
          windowSize={7}
          ListEmptyComponent={
            <EmptyState
              title={searching ? 'No matches' : 'Nothing here'}
              message={searching ? 'Try a different symbol.' : 'This folder has no instruments.'}
            />
          }
          contentContainerStyle={rows.length === 0 ? styles.empty : undefined}
        />
      )}
    </Screen>
  );
});

const styles = StyleSheet.create({
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  searchIcon: { fontSize: 22, lineHeight: 26 },
  search: { flex: 1, height: 40, fontSize: 17 },
  homeRow: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowText: { flex: 1, gap: 1 },
  folderName: { flex: 1 },
  badge: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 3,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  empty: { flexGrow: 1 },
});
