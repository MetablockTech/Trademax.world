import { useFocusEffect, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp, NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, RefreshControl, StyleSheet, View } from 'react-native';

import { IconButton } from '@/components/common/Button';
import { PlusIcon } from '@/components/common/MenuIcons';
import { ConnectionPill } from '@/components/common/ConnectionPill';
import { EmptyState, ErrorView, QuoteRowSkeleton } from '@/components/common/Feedback';
import { DrawerButton } from '@/components/common/DrawerButton';
import { Screen } from '@/components/common/Screen';
import { AddInstrumentSheet } from '@/components/quotes/AddInstrumentSheet';
import { SymbolCountHint } from '@/components/quotes/SymbolCountHint';
import { WatchlistEditor } from '@/components/quotes/WatchlistEditor';
import { AppText } from '@/components/common/Text';
import { QUOTE_ROW_HEIGHT, QuoteRow } from '@/components/quotes/QuoteRow';
import { fontSize, spacing } from '@/constants/theme';
import { useFavourites } from '@/hooks/useFavourites';
import { useSymbolSubscriptions } from '@/hooks/useQuote';
import { useTheme } from '@/hooks/useTheme';
import type { QuotesStackParamList, RootStackParamList } from '@/navigation/types';
import { useInstrumentsStore } from '@/store/instrumentsStore';
import { useWatchlistStore } from '@/store/watchlistStore';
import type { Instrument } from '@/types/market';

type Props = NativeStackScreenProps<QuotesStackParamList, 'QuotesList'>;

/** The order ticket is a ROOT-level modal, not a route in this stack. */
type RootNav = NativeStackNavigationProp<RootStackParamList>;



/**
 * Market Watch.
 *
 * The screen holds ONE subscription for the visible symbol set and lets
 * each row read its own quote. Nothing about a price passes through this
 * component, which is why a busy market does not re-render the list.
 */
export const QuotesScreen = (_props: Props): React.JSX.Element => {
  const { colors } = useTheme();
  const rootNavigation = useNavigation<RootNav>();

  const symbols = useInstrumentsStore((s) => s.symbols);
  const bySymbol = useInstrumentsStore((s) => s.bySymbol);
  const loading = useInstrumentsStore((s) => s.loading);
  const refreshing = useInstrumentsStore((s) => s.refreshing);
  const error = useInstrumentsStore((s) => s.error);
  const load = useInstrumentsStore((s) => s.load);
  // Searching the catalogue moved to AddInstrumentSheet, which is the only
  // place it is reachable from now.

  // The server's Favorites — the sidebar Watchlist's and the web's list too.
  const { symbols: favourites, loaded: listLoaded, toggle: toggleFavourite, move: moveFavourite } = useFavourites();
  const listError = useWatchlistStore((s) => s.error);
  const listRefreshing = useWatchlistStore((s) => s.refreshing);
  const loadLists = useWatchlistStore((s) => s.load);

  // Back on this tab: pick up what changed on the sidebar Watchlist or the web.
  useFocusEffect(
    useCallback(() => {
      if (useWatchlistStore.getState().loaded) void loadLists();
    }, [loadLists]),
  );

  /** Watchlist editor — remove and reorder, over the same rows. */
  const [editing, setEditing] = useState(false);
  /** The catalogue, for putting instruments ON the list. */
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    void load();
  }, [load]);

  // ── Visible set ───────────────────────────────────────────────────
  /**
   * The trader's own list — not the catalogue.
   *
   * This screen used to render every instrument the platform carries, with
   * favourites merely floated to the top. A terminal's main list should be
   * what someone chose to watch; everything else now lives behind the "+",
   * which is also where searching the catalogue happens.
   *
   * Built from `favourites` rather than filtered out of `symbols`, so the
   * SHORTLIST's own order is the order on screen and the editor's arrows mean
   * something. A starred symbol the catalogue has not loaded is skipped here
   * — there is no price or name to draw a row with — but it survives in the
   * editor, where it can still be removed.
   */
  const instruments = useMemo(
    (): Instrument[] =>
      favourites
        .map((symbol) => bySymbol[symbol])
        .filter((instrument): instrument is Instrument => Boolean(instrument)),
    [favourites, bySymbol],
  );

  const visibleSymbols = useMemo(() => instruments.map((i) => i.symbol), [instruments]);

  // ONE subscription for the whole visible set, diffed as it changes.
  useSymbolSubscriptions(visibleSymbols);


  // ── Handlers ──────────────────────────────────────────────────────
  /**
   * Straight to the order ticket.
   *
   * A quote row is tapped because the trader wants to act on that price,
   * and the detail screen in between was a page of figures they had
   * already read off the row. The ticket is where the size is set, so
   * the ticket is where the tap lands.
   */
  const handlePress = useCallback(
    (symbol: string) => rootNavigation.navigate('OrderTicket', { symbol }),
    [rootNavigation],
  );

  const handleLongPress = useCallback(
    (symbol: string) => void toggleFavourite(symbol),
    [toggleFavourite],
  );

  const handleRefresh = useCallback(() => {
    void load({ refresh: true });
    void loadLists({ refresh: true });
  }, [load, loadLists]);

  const retry = useCallback(() => {
    void load();
    void loadLists();
  }, [load, loadLists]);


  const renderItem = useCallback(
    ({ item }: { item: Instrument }) => (
      <QuoteRow
        instrument={item}
        onPress={handlePress}
        onLongPress={handleLongPress}
        isFavourite={favourites.includes(item.symbol)}
      />
    ),
    [handlePress, handleLongPress, favourites],
  );

  const keyExtractor = useCallback((item: Instrument) => item.symbol, []);

  /**
   * Fixed row height lets FlatList skip measurement entirely, which is
   * what keeps scrolling smooth while prices are updating underneath.
   */
  const getItemLayout = useCallback(
    (_: unknown, index: number) => ({
      length: QUOTE_ROW_HEIGHT,
      offset: QUOTE_ROW_HEIGHT * index,
      index,
    }),
    [],
  );

  // Until the list has loaded (or failed to), an empty screen is not an empty list.
  const showSkeletons = (loading || (!listLoaded && !listError)) && instruments.length === 0;
  const shownError = error ?? (listLoaded ? null : listError);

  // Both take the whole screen and bring their own header, so they return
  // EARLY rather than rendering inside this one — nesting them under the
  // Quotes header would stack two headers on top of each other.
  if (adding) return <AddInstrumentSheet onClose={() => setAdding(false)} />;
  if (editing) {
    return (
      <WatchlistEditor
        symbols={favourites}
        bySymbol={bySymbol}
        onRemove={(symbol) => void toggleFavourite(symbol)}
        onMove={(symbol, toIndex) => void moveFavourite(symbol, toIndex)}
        onDone={() => setEditing(false)}
        onAdd={() => { setEditing(false); setAdding(true); }}
      />
    );
  }

  return (
    <Screen>
      <View style={[styles.header, { borderBottomColor: colors.border }]}>
        <View style={styles.headerTop}>
          <View style={styles.titleRow}>
            <DrawerButton />
            <AppText variant="title">Quotes</AppText>
          </View>

          <View style={styles.headerActions}>
            <ConnectionPill compact />

            {/* Add first, edit second — the list is empty before it is untidy,
                and "+" is what a new trader needs to find. */}
            <IconButton onPress={() => setAdding(true)} accessibilityLabel="Add instruments">
              <PlusIcon />
            </IconButton>

            <IconButton
              onPress={() => setEditing((v) => !v)}
              disabled={!editing && favourites.length === 0}
              accessibilityLabel={editing ? 'Done editing the watchlist' : 'Edit watchlist'}
            >
              {/* Always white; IconButton already dims itself when disabled,
                  so a second dimmed tone here just made it harder to see. */}
              <AppText style={styles.headerGlyph} weight="600">
                {editing ? '✓' : '✎'}
              </AppText>
            </IconButton>
          </View>
        </View>

      </View>

      {/* Past 20 symbols: the 15–20 advice. A hint only — adding still works. */}
      <SymbolCountHint count={favourites.length} />

      {showSkeletons ? (
        <View>
          {Array.from({ length: 8 }).map((_, index) => (
            <QuoteRowSkeleton key={index} />
          ))}
        </View>
      ) : shownError && instruments.length === 0 ? (
        <ErrorView error={shownError} onRetry={retry} />
      ) : instruments.length === 0 ? (
        <EmptyState
          title="Your watchlist is empty"
          message="Add the instruments you want to follow and they will track here with live prices."
          actionLabel="Add instruments"
          onAction={() => setAdding(true)}
        />
      ) : (
        <FlatList
          data={instruments}
          keyExtractor={keyExtractor}
          renderItem={renderItem}
          getItemLayout={getItemLayout}
          // Tuned for a dense list of live rows: keep a modest window so
          // off-screen rows are not re-rendering on every tick.
          initialNumToRender={12}
          maxToRenderPerBatch={8}
          windowSize={7}
          removeClippedSubviews
          refreshControl={
            <RefreshControl
              refreshing={refreshing || listRefreshing}
              onRefresh={handleRefresh}
              tintColor={colors.accent}
              colors={[colors.accent]}
            />
          }
        />
      )}
    </Screen>
  );
};

const styles = StyleSheet.create({
  // Bigger than any text variant: these two are the screen's only controls and
  // sit alone in a 40pt target, so they can carry the extra weight.
  headerGlyph: { fontSize: 26, lineHeight: 30, color: '#FFFFFF' },
  titleRow: { flexDirection: 'row', alignItems: 'center' },
  header: { borderBottomWidth: StyleSheet.hairlineWidth, paddingBottom: spacing.sm },
  headerTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    gap: spacing.md,
  },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
});
