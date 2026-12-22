import React, { memo, useCallback, useState } from 'react';
import { FlatList, Pressable, StyleSheet, View } from 'react-native';

import { IconButton } from '@/components/common/Button';
import { BackIcon, PlusIcon, TrashIcon } from '@/components/common/MenuIcons';
import { EmptyState } from '@/components/common/Feedback';
import { Header, Screen } from '@/components/common/Screen';
import { AppText } from '@/components/common/Text';
import { spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import type { Instrument } from '@/types/market';

/**
 * Selected symbols — the watchlist, in edit mode.
 *
 * Its own screen rather than a mode layered over the quote list: editing is a
 * different job from watching, and the row a trader taps here removes an
 * instrument instead of opening it. Sharing the list would put two meanings on
 * one tap.
 *
 * Nothing here is live-priced. This is a list being rearranged, and a column
 * of numbers ticking under a finger aimed at a control is noise at exactly the
 * wrong moment — it also stops quote subscriptions churning as rows move.
 */
export const WatchlistEditor = memo(function WatchlistEditor({
  symbols,
  bySymbol,
  onRemove,
  onMove,
  onDone,
  onAdd,
}: {
  symbols: readonly string[];
  bySymbol: Record<string, Instrument | undefined>;
  onRemove: (symbol: string) => void;
  onMove: (symbol: string, toIndex: number) => void;
  onDone: () => void;
  onAdd: () => void;
}): React.JSX.Element {
  const { colors } = useTheme();

  /**
   * Symbols ticked for deletion.
   *
   * Tap to select, then one press of the bin. Removing on the row's own tap
   * would delete a watchlist entry with a single stray touch and no undo —
   * and on a list this dense, a stray touch is the normal case.
   */
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const toggleSelected = useCallback((symbol: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(symbol)) next.delete(symbol);
      else next.add(symbol);
      return next;
    });
  }, []);

  const removeSelected = useCallback(() => {
    // Snapshotted before the loop: onRemove mutates the list this is iterating
    // the names of.
    const doomed = [...selected];
    setSelected(new Set());
    doomed.forEach((symbol) => onRemove(symbol));
  }, [onRemove, selected]);

  const renderRow = useCallback(
    ({ item, index }: { item: string; index: number }) => {
      const instrument = bySymbol[item];
      const picked = selected.has(item);
      const first = index === 0;
      const last = index === symbols.length - 1;

      return (
        <Pressable
          onPress={() => toggleSelected(item)}
          android_ripple={{ color: colors.surfaceSunken }}
          style={[
            styles.row,
            { borderBottomColor: colors.border },
            picked ? { backgroundColor: colors.accentSoft } : null,
          ]}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: picked }}
          accessibilityLabel={`${item}${instrument?.name ? ', ' + instrument.name : ''}`}
        >
          <View style={styles.rowText}>
            <AppText variant="title" weight="500" numberOfLines={1}>
              {item}
            </AppText>
            {/* A starred symbol the catalogue has not loaded still gets a row,
                and says so — hiding it would make it impossible to remove. */}
            <AppText variant="body" tone="tertiary" numberOfLines={1}>
              {instrument?.name ?? 'Not in the current instrument list'}
            </AppText>
          </View>

          <View style={styles.handle}>
            <Pressable
              onPress={() => onMove(item, index - 1)}
              disabled={first}
              hitSlop={10}
              android_ripple={{ color: colors.surfaceSunken, borderless: true }}
              style={{ opacity: first ? 0.2 : 1 }}
              accessibilityRole="button"
              accessibilityLabel={`Move ${item} up`}
            >
              <AppText variant="heading" tone="secondary">
                ⌃
              </AppText>
            </Pressable>
            <Pressable
              onPress={() => onMove(item, index + 1)}
              disabled={last}
              hitSlop={10}
              android_ripple={{ color: colors.surfaceSunken, borderless: true }}
              style={{ opacity: last ? 0.2 : 1 }}
              accessibilityRole="button"
              accessibilityLabel={`Move ${item} down`}
            >
              <AppText variant="heading" tone="secondary">
                ⌄
              </AppText>
            </Pressable>
          </View>
        </Pressable>
      );
    },
    [bySymbol, colors, onMove, selected, symbols.length, toggleSelected],
  );

  const count = selected.size;

  return (
    <Screen sunken edges={['top']}>
      <Header
        title="Selected symbols"
        subtitle={count > 0 ? `${count} selected` : undefined}
        left={
          <IconButton onPress={onDone} accessibilityLabel="Done">
            <BackIcon />
          </IconButton>
        }
        right={
          <View style={styles.actions}>
            <IconButton onPress={onAdd} accessibilityLabel="Add instruments">
              <PlusIcon />
            </IconButton>
            <IconButton
              onPress={removeSelected}
              disabled={count === 0}
              accessibilityLabel={count === 0 ? 'Select symbols to remove' : `Remove ${count} symbols`}
            >
              {/* Red only once something is actually selected — a permanently
                  red bin on a list with nothing picked reads as a warning. */}
              <TrashIcon color={count > 0 ? colors.down : undefined} />
            </IconButton>
          </View>
        }
      />

      <FlatList
        data={symbols as string[]}
        keyExtractor={(symbol) => symbol}
        renderItem={renderRow}
        ListEmptyComponent={
          <EmptyState
            title="No symbols selected"
            message="Add the instruments you want to follow and they will appear here."
            actionLabel="Add instruments"
            onAction={onAdd}
          />
        }
        contentContainerStyle={symbols.length === 0 ? styles.empty : undefined}
      />
    </Screen>
  );
});

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowText: { flex: 1, gap: 2 },
  handle: { alignItems: 'center', justifyContent: 'center' },
  actions: { flexDirection: 'row', alignItems: 'center' },
  empty: { flexGrow: 1 },
});
