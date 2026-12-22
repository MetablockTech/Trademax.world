import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, Pressable, RefreshControl, ScrollView, Share, StyleSheet, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';

import { Button } from '@/components/common/Button';
import { DrawerButton } from '@/components/common/DrawerButton';
import { Banner, EmptyState, ErrorView, LoadingView } from '@/components/common/Feedback';
import { KebabIcon, PlusIcon } from '@/components/common/MenuIcons';
import { Header, Screen } from '@/components/common/Screen';
import { Sheet } from '@/components/common/Sheet';
import { AppText } from '@/components/common/Text';
import {
  AddSymbolSheet,
  ImportSheet,
  ItemActionsSheet,
  ListActionsSheet,
  ListFormSheet,
  TransferSheet,
} from '@/components/watchlist/WatchlistSheets';
import { spacing } from '@/constants/theme';
import { useMarketCatalog } from '@/hooks/useMarketCatalog';
import { useQuote, useSymbolSubscriptions } from '@/hooks/useQuote';
import { useTheme } from '@/hooks/useTheme';
import { openWebDestination } from '@/navigation/openWebDestination';
import type { MoreStackParamList } from '@/navigation/types';
import { useInstrumentsStore } from '@/store/instrumentsStore';
import { useToastStore } from '@/store/toastStore';
import { selectActiveList, useWatchlistStore } from '@/store/watchlistStore';
import type { Watchlist, WatchlistItem } from '@/types/alerts';
import { formatPercent, formatPrice } from '@/utils/format';
import { shareLink } from '@/utils/watchlist';

type Props = NativeStackScreenProps<MoreStackParamList, 'Watchlist'>;

/**
 * My Watchlists.
 *
 * Named lists kept on the account (so they follow the trader from device to
 * device): create, rename with an icon and a colour tag, duplicate, delete,
 * share and import; inside a list, add by search, pin to the top, move or
 * copy to another list, remove. Each row carries its own live price.
 *
 * The Quotes tab's star is a different thing — a device-local favourite.
 *
 * Not here: drag-to-reorder. Pinning covers "keep this one on top".
 */
export const WatchlistScreen = ({ navigation }: Props): React.JSX.Element => {
  const { colors } = useTheme();
  const showToast = useToastStore((s) => s.show);

  const watchlists = useWatchlistStore(useShallow((s) => s.watchlists));
  const active = useWatchlistStore(selectActiveList);
  const loading = useWatchlistStore((s) => s.loading);
  const refreshing = useWatchlistStore((s) => s.refreshing);
  const error = useWatchlistStore((s) => s.error);
  const store = useWatchlistStore.getState;

  const { instruments } = useMarketCatalog();
  const known = useMemo(() => new Set(instruments.map((i) => i.symbol)), [instruments]);

  const [form, setForm] = useState<'create' | 'edit' | null>(null);
  const [adding, setAdding] = useState(false);
  const [listMenu, setListMenu] = useState<Watchlist | null>(null);
  const [importing, setImporting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<Watchlist | null>(null);
  const [itemMenu, setItemMenu] = useState<WatchlistItem | null>(null);
  const [transfer, setTransfer] = useState<{ item: WatchlistItem; mode: 'move' | 'copy' } | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    void useWatchlistStore.getState().load();
  }, []);

  const items = useMemo(() => active?.items ?? [], [active]);
  useSymbolSubscriptions(useMemo(() => items.map((i) => i.symbol), [items]));

  const fail = useCallback(
    (title: string) => (e: unknown) => showToast({ tone: 'down', title, message: (e as { message?: string }).message }),
    [showToast],
  );

  const openSymbol = useCallback(
    (symbol: string) => openWebDestination(navigation, { kind: 'instrument', symbol }),
    [navigation],
  );

  const share = async (list: Watchlist): Promise<void> => {
    try {
      await Share.share({ title: list.name, message: `${list.emoji ? `${list.emoji} ` : ''}${list.name}\n${shareLink(list)}` });
    } catch {
      /* dismissed */
    }
  };

  const renderItem = useCallback(
    ({ item }: { item: WatchlistItem }) => (
      <WatchRow item={item} onOpen={() => openSymbol(item.symbol)} onMenu={() => setItemMenu(item)} />
    ),
    [openSymbol],
  );

  const others = watchlists.filter((w) => w.id !== active?.id);

  return (
    <Screen sunken edges={['top']}>
      <Header
        title="My Watchlists"
        left={<DrawerButton />}
        right={
          <Pressable onPress={() => setForm('create')} hitSlop={10} accessibilityRole="button" accessibilityLabel="New list">
            <PlusIcon color={colors.accent} />
          </Pressable>
        }
      />

      {error && watchlists.length ? <Banner message={error.message} tone="danger" /> : null}

      {loading && !watchlists.length ? (
        <LoadingView label="Loading your watchlists" />
      ) : error && !watchlists.length ? (
        <ErrorView error={error} onRetry={() => void store().load()} />
      ) : !watchlists.length ? (
        <View style={styles.flex}>
          <EmptyState
            title="Create your first watchlist"
            message="Organize trading pairs into custom lists like Favorites, Scalping, or Futures."
            actionLabel="+ New Watchlist"
            onAction={() => setForm('create')}
          />
          <Button label="Import a list" variant="ghost" onPress={() => setImporting(true)} />
        </View>
      ) : (
        <>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.lists} style={styles.listsBar}>
            {watchlists.map((w) => {
              const on = w.id === active?.id;
              return (
                <Pressable
                  key={w.id}
                  onPress={() => (on ? setListMenu(w) : store().setActive(w.id))}
                  onLongPress={() => setListMenu(w)}
                  style={[
                    styles.listChip,
                    {
                      borderColor: on ? colors.accent : colors.border,
                      backgroundColor: on ? colors.accentSoft : colors.surface,
                    },
                  ]}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                  accessibilityHint={on ? 'Opens the list actions' : 'Opens the list'}
                >
                  {w.color ? <View style={[styles.dot, { backgroundColor: w.color }]} /> : null}
                  <AppText variant="label" weight={on ? '700' : '500'} tone={on ? 'accent' : 'default'} numberOfLines={1}>
                    {`${w.emoji ? `${w.emoji} ` : ''}${w.name}`}
                  </AppText>
                  <AppText variant="micro" tone="tertiary" numeric>
                    {w.itemCount}
                  </AppText>
                </Pressable>
              );
            })}
          </ScrollView>

          {active ? (
            <View style={[styles.toolbar, { borderBottomColor: colors.border }]}>
              <View style={styles.flex}>
                <AppText variant="heading" weight="700" numberOfLines={1}>
                  {`${active.emoji ? `${active.emoji} ` : ''}${active.name}`}
                </AppText>
                <AppText variant="micro" tone="tertiary">
                  {`${active.itemCount} symbol${active.itemCount === 1 ? '' : 's'}${active.isDefault ? ' · Favorites' : ''}`}
                </AppText>
              </View>
              <Button label="+ Add Symbol" size="sm" variant="secondary" onPress={() => setAdding(true)} />
              <Pressable onPress={() => setListMenu(active)} hitSlop={10} accessibilityRole="button" accessibilityLabel="List actions">
                <KebabIcon color={colors.textSecondary} />
              </Pressable>
            </View>
          ) : null}

          <FlatList
            data={items}
            keyExtractor={(i) => i.id || i.symbol}
            renderItem={renderItem}
            refreshControl={
              <RefreshControl refreshing={refreshing} onRefresh={() => void store().load({ refresh: true })} tintColor={colors.accent} />
            }
            ListEmptyComponent={
              <EmptyState
                title="This watchlist is empty"
                message="Add trading pairs to track prices, set up quick trades, and organize your strategy."
                actionLabel="+ Add Symbols"
                onAction={() => setAdding(true)}
              />
            }
            contentContainerStyle={items.length ? undefined : styles.emptyList}
          />
        </>
      )}

      <ListFormSheet
        visible={form !== null}
        initial={form === 'edit' && active ? active : null}
        onClose={() => setForm(null)}
        onSubmit={async (style) => {
          if (form === 'edit' && active) await store().updateList(active.id, style);
          else await store().createList(style);
        }}
      />

      <AddSymbolSheet
        visible={adding}
        list={active}
        onClose={() => setAdding(false)}
        onAdd={async (symbol) => {
          if (active) await store().addSymbol(active.id, symbol);
        }}
      />

      <ListActionsSheet
        list={listMenu}
        onClose={() => setListMenu(null)}
        onEdit={() => {
          if (listMenu) store().setActive(listMenu.id);
          setListMenu(null);
          setForm('edit');
        }}
        onDuplicate={() => {
          const l = listMenu;
          setListMenu(null);
          if (l) void store().duplicateList(l.id).then(() => showToast({ tone: 'accent', title: `Duplicated "${l.name}"` }), fail('Could not duplicate'));
        }}
        onShare={() => {
          const l = listMenu;
          setListMenu(null);
          if (l) void share(l);
        }}
        onImport={() => {
          setListMenu(null);
          setImporting(true);
        }}
        onDelete={() => {
          setConfirmDelete(listMenu);
          setListMenu(null);
        }}
      />

      <ImportSheet
        visible={importing}
        known={known}
        onClose={() => setImporting(false)}
        onImport={async (list) => {
          const created = await store().importList(list);
          showToast({ tone: 'accent', title: `Imported "${created.name}"`, message: `${created.itemCount} symbols` });
        }}
      />

      <Sheet
        visible={confirmDelete !== null}
        onClose={() => setConfirmDelete(null)}
        title="Delete this watchlist?"
        subtitle={confirmDelete ? `${confirmDelete.name} · ${confirmDelete.itemCount} symbols` : undefined}
        footer={
          <View style={styles.footer}>
            <View style={styles.flex}>
              <Button label="Keep it" variant="secondary" fullWidth onPress={() => setConfirmDelete(null)} />
            </View>
            <View style={styles.flex}>
              <Button
                label="Delete"
                variant="danger"
                fullWidth
                loading={deleting}
                onPress={() => {
                  const l = confirmDelete;
                  if (!l) return;
                  setDeleting(true);
                  void store()
                    .deleteList(l.id)
                    .then(() => setConfirmDelete(null), fail('Could not delete'))
                    .finally(() => setDeleting(false));
                }}
              />
            </View>
          </View>
        }
      >
        <AppText variant="caption" tone="secondary">
          The list and its symbols are removed from your account on every device.
        </AppText>
      </Sheet>

      <ItemActionsSheet
        item={itemMenu}
        canTransfer={others.length > 0}
        onClose={() => setItemMenu(null)}
        onOpen={() => {
          const s = itemMenu?.symbol;
          setItemMenu(null);
          if (s) openSymbol(s);
        }}
        onPin={() => {
          const it = itemMenu;
          setItemMenu(null);
          if (it && active) void store().pinSymbol(active.id, it.id, !it.pinned).catch(fail('Could not pin'));
        }}
        onTransfer={(mode) => {
          const it = itemMenu;
          setItemMenu(null);
          if (it) setTransfer({ item: it, mode });
        }}
        onRemove={() => {
          const it = itemMenu;
          setItemMenu(null);
          if (it && active) void store().removeSymbol(active.id, it.id).catch(fail('Could not remove'));
        }}
      />

      <TransferSheet
        mode={transfer?.mode ?? null}
        symbol={transfer?.item.symbol ?? ''}
        targets={others}
        onClose={() => setTransfer(null)}
        onPick={(targetId) => {
          const t = transfer;
          setTransfer(null);
          if (!t || !active) return;
          const target = watchlists.find((w) => w.id === targetId);
          void store()
            .transferSymbol(active.id, t.item.id, targetId, t.mode)
            .then(
              () => showToast({ tone: 'accent', title: `${t.mode === 'move' ? 'Moved' : 'Copied'} ${t.item.symbol} to ${target?.name ?? 'list'}` }),
              fail(t.mode === 'move' ? 'Could not move' : 'Could not copy'),
            );
        }}
      />
    </Screen>
  );
};

/** One row, with its own live price (the screen holds the subscriptions). */
const WatchRow = ({ item, onOpen, onMenu }: { item: WatchlistItem; onOpen: () => void; onMenu: () => void }): React.JSX.Element => {
  const { colors } = useTheme();
  const instrument = useInstrumentsStore((s) => s.bySymbol[item.symbol]);
  const quote = useQuote(item.symbol);
  const precision = instrument?.pricePrecision ?? 2;
  const change = quote?.changePercent;
  return (
    <Pressable
      onPress={onOpen}
      onLongPress={onMenu}
      android_ripple={{ color: colors.surfaceSunken }}
      style={[styles.row, { borderBottomColor: colors.border, backgroundColor: colors.surface }]}
      accessibilityRole="button"
      accessibilityLabel={item.symbol}
    >
      <View style={styles.flex}>
        <AppText variant="label" weight="700">
          {`${item.pinned ? '📌 ' : ''}${item.symbol}`}
        </AppText>
        {instrument?.name ? (
          <AppText variant="micro" tone="tertiary" numberOfLines={1}>
            {instrument.name}
          </AppText>
        ) : null}
      </View>
      <View style={styles.price}>
        <AppText variant="label" numeric weight="600">
          {formatPrice(quote?.last ?? quote?.bid, precision)}
        </AppText>
        {change !== undefined && change !== null ? (
          <AppText variant="micro" numeric tone={change > 0 ? 'up' : change < 0 ? 'down' : 'tertiary'}>
            {formatPercent(change)}
          </AppText>
        ) : null}
      </View>
      <Pressable onPress={onMenu} hitSlop={10} accessibilityRole="button" accessibilityLabel={`${item.symbol} actions`}>
        <KebabIcon color={colors.textTertiary} />
      </Pressable>
    </Pressable>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  listsBar: { flexGrow: 0 },
  lists: { gap: spacing.xs, padding: spacing.md, paddingBottom: spacing.sm },
  listChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs + 2,
    borderRadius: 999,
    borderWidth: 1,
    maxWidth: 220,
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  price: { alignItems: 'flex-end', gap: 1 },
  emptyList: { flexGrow: 1 },
  footer: { flexDirection: 'row', gap: spacing.md },
});

