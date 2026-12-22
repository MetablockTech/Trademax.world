import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, TextInput, View } from 'react-native';

import { instrumentsApi } from '@/api/instruments.api';
import { Button } from '@/components/common/Button';
import { TextField } from '@/components/common/Controls';
import { SearchField } from '@/components/common/SearchField';
import { Sheet } from '@/components/common/Sheet';
import { AppText } from '@/components/common/Text';
import { radius, spacing } from '@/constants/theme';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { useTheme } from '@/hooks/useTheme';
import type { Watchlist, WatchlistItem } from '@/types/alerts';
import type { Instrument } from '@/types/market';
import { COLOR_CHOICES, EMOJI_CHOICES, LIST_NAME_MAX, listNameError, parseImport, splitKnown, type SharedList } from '@/utils/watchlist';

/**
 * The Watchlist screen's sheets:
 * create / edit a list, add symbols, an item's actions, move / copy to
 * another list, import, and the list's own actions.
 */

const Footer = ({ children }: { children: React.ReactNode }): React.JSX.Element => <View style={styles.footer}>{children}</View>;

/* ── Create / edit a list ─────────────────────────────────────────────── */

export const ListFormSheet = ({
  visible,
  initial,
  onClose,
  onSubmit,
}: {
  visible: boolean;
  /** Present → edit; absent → create. */
  initial: Pick<Watchlist, 'name' | 'emoji' | 'color'> | null;
  onClose: () => void;
  onSubmit: (style: { name: string; emoji: string; color: string }) => Promise<void>;
}): React.JSX.Element => {
  const { colors } = useTheme();
  const [name, setName] = useState('');
  const [emoji, setEmoji] = useState<string>('⭐');
  const [color, setColor] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) return;
    setName(initial?.name ?? '');
    setEmoji(initial ? initial.emoji : '⭐');
    setColor(initial?.color ?? '');
    setError(null);
  }, [initial, visible]);

  const submit = async (): Promise<void> => {
    const refusal = listNameError(name);
    if (refusal) {
      setError(refusal);
      return;
    }
    setBusy(true);
    try {
      await onSubmit({ name: name.trim(), emoji, color });
      onClose();
    } catch (e) {
      // 409 DUPLICATE and friends — the server's sentence, kept in the sheet.
      setError((e as { message?: string }).message ?? 'Could not save the list.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title={initial ? 'Edit watchlist' : 'New watchlist'}
      footer={
        <Footer>
          <View style={styles.flex}>
            <Button label="Cancel" variant="secondary" fullWidth onPress={onClose} disabled={busy} />
          </View>
          <View style={styles.flex}>
            <Button label={initial ? 'Save' : 'Create'} fullWidth loading={busy} onPress={() => void submit()} />
          </View>
        </Footer>
      }
    >
      <TextField
        label={`Name (max ${LIST_NAME_MAX})`}
        value={name}
        onChange={(v) => {
          setName(v.slice(0, LIST_NAME_MAX));
          setError(null);
        }}
        placeholder="e.g. Scalping"
        autoCapitalize="words"
        error={error}
      />
      <AppText variant="micro" tone="tertiary" uppercase style={styles.label}>
        Icon
      </AppText>
      <View style={styles.wrap}>
        {EMOJI_CHOICES.map((e) => (
          <Pressable
            key={e}
            onPress={() => setEmoji(e === emoji ? '' : e)}
            style={[styles.emoji, { borderColor: e === emoji ? colors.accent : colors.border, backgroundColor: e === emoji ? colors.accentSoft : 'transparent' }]}
            accessibilityRole="button"
            accessibilityState={{ selected: e === emoji }}
          >
            <AppText variant="heading">{e}</AppText>
          </Pressable>
        ))}
      </View>
      <AppText variant="micro" tone="tertiary" uppercase style={styles.label}>
        Colour tag
      </AppText>
      <View style={styles.wrap}>
        {COLOR_CHOICES.map((c) => (
          <Pressable
            key={c || 'none'}
            onPress={() => setColor(c)}
            style={[
              styles.swatch,
              { borderColor: c === color ? colors.text : colors.border, backgroundColor: c || 'transparent' },
            ]}
            accessibilityRole="button"
            accessibilityLabel={c ? `Colour ${c}` : 'No colour'}
            accessibilityState={{ selected: c === color }}
          >
            {!c ? (
              <AppText variant="micro" tone="tertiary">
                ∅
              </AppText>
            ) : null}
          </Pressable>
        ))}
      </View>
    </Sheet>
  );
};

/* ── Add symbols ──────────────────────────────────────────────────────── */

export const AddSymbolSheet = ({
  visible,
  list,
  onClose,
  onAdd,
}: {
  visible: boolean;
  list: Watchlist | null;
  onClose: () => void;
  onAdd: (symbol: string) => Promise<void>;
}): React.JSX.Element => {
  const { colors } = useTheme();
  const [query, setQuery] = useState('');
  const term = useDebouncedValue(query.trim(), 300);
  const [results, setResults] = useState<Instrument[]>([]);
  const [searching, setSearching] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inList = useMemo(() => new Set(list?.items.map((i) => i.symbol) ?? []), [list]);

  useEffect(() => {
    if (!visible) {
      setQuery('');
      setResults([]);
      setError(null);
    }
  }, [visible]);

  useEffect(() => {
    if (term.length < 1) {
      setResults([]);
      return;
    }
    const ctrl = new AbortController();
    setSearching(true);
    instrumentsApi
      .search(term, ctrl.signal)
      .then((rows) => setResults(rows.map((r) => r.instrument)))
      .catch(() => undefined)
      .finally(() => setSearching(false));
    return () => ctrl.abort();
  }, [term]);

  const add = async (symbol: string): Promise<void> => {
    setAdding(symbol);
    setError(null);
    try {
      await onAdd(symbol);
    } catch (e) {
      setError((e as { message?: string }).message ?? `Could not add ${symbol}.`);
    } finally {
      setAdding(null);
    }
  };

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title="Add symbols"
      subtitle={list ? `to ${list.emoji ? `${list.emoji} ` : ''}${list.name}` : undefined}
      footer={
        <Footer>
          <View style={styles.flex}>
            <Button label="Done" variant="secondary" fullWidth onPress={onClose} />
          </View>
        </Footer>
      }
    >
      <SearchField value={query} onChange={setQuery} placeholder="Search symbol or name" autoFocus autoCapitalize="characters" />
      {error ? (
        <AppText variant="caption" tone="down">
          {error}
        </AppText>
      ) : null}
      {searching ? <ActivityIndicator color={colors.accent} /> : null}
      {!searching && term && !results.length ? (
        <AppText variant="caption" tone="tertiary" style={styles.center}>
          {`No instrument matches "${term}".`}
        </AppText>
      ) : null}
      {results.map((r) => {
        const has = inList.has(r.symbol);
        return (
          <View key={r.symbol} style={[styles.result, { borderBottomColor: colors.border }]}>
            <View style={styles.flex}>
              <AppText variant="label" weight="700">
                {r.symbol}
              </AppText>
              <AppText variant="micro" tone="tertiary" numberOfLines={1}>
                {r.name}
              </AppText>
            </View>
            {has ? (
              <AppText variant="caption" tone="up" weight="700">
                ✓ Added
              </AppText>
            ) : (
              <Button label="Add" size="sm" variant="secondary" loading={adding === r.symbol} disabled={adding !== null} onPress={() => void add(r.symbol)} />
            )}
          </View>
        );
      })}
    </Sheet>
  );
};

/* ── A row's actions, and move / copy ─────────────────────────────────── */

const ActionRow = ({ label, tone, onPress }: { label: string; tone?: 'down'; onPress: () => void }): React.JSX.Element => {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      android_ripple={{ color: colors.surfaceSunken }}
      style={[styles.action, { borderBottomColor: colors.border }]}
      accessibilityRole="button"
    >
      <AppText variant="label" weight="600" tone={tone}>
        {label}
      </AppText>
    </Pressable>
  );
};

export const ItemActionsSheet = ({
  item,
  canTransfer,
  onClose,
  onOpen,
  onPin,
  onTransfer,
  onRemove,
}: {
  item: WatchlistItem | null;
  canTransfer: boolean;
  onClose: () => void;
  onOpen: () => void;
  onPin: () => void;
  onTransfer: (mode: 'move' | 'copy') => void;
  onRemove: () => void;
}): React.JSX.Element => (
  <Sheet visible={item !== null} onClose={onClose} title={item?.symbol ?? ''}>
    <ActionRow label="Open" onPress={onOpen} />
    <ActionRow label={item?.pinned ? 'Unpin' : 'Pin to top'} onPress={onPin} />
    {canTransfer ? <ActionRow label="Move to another list…" onPress={() => onTransfer('move')} /> : null}
    {canTransfer ? <ActionRow label="Copy to another list…" onPress={() => onTransfer('copy')} /> : null}
    <ActionRow label="Remove from list" tone="down" onPress={onRemove} />
  </Sheet>
);

export const TransferSheet = ({
  mode,
  symbol,
  targets,
  onClose,
  onPick,
}: {
  mode: 'move' | 'copy' | null;
  symbol: string;
  targets: Watchlist[];
  onClose: () => void;
  onPick: (targetId: string) => void;
}): React.JSX.Element => (
  <Sheet visible={mode !== null} onClose={onClose} title={mode === 'move' ? 'Move to watchlist' : 'Copy to watchlist'} subtitle={symbol}>
    {targets.map((t) => (
      <ActionRow key={t.id} label={`${t.emoji ? `${t.emoji} ` : ''}${t.name} (${t.itemCount})`} onPress={() => onPick(t.id)} />
    ))}
  </Sheet>
);

/* ── The list's own actions ───────────────────────────────────────────── */

export const ListActionsSheet = ({
  list,
  onClose,
  onEdit,
  onDuplicate,
  onShare,
  onImport,
  onDelete,
}: {
  list: Watchlist | null;
  onClose: () => void;
  onEdit: () => void;
  onDuplicate: () => void;
  onShare: () => void;
  onImport: () => void;
  onDelete: () => void;
}): React.JSX.Element => (
  <Sheet visible={list !== null} onClose={onClose} title={list ? `${list.emoji ? `${list.emoji} ` : ''}${list.name}` : ''}>
    <ActionRow label="Rename / change icon" onPress={onEdit} />
    <ActionRow label="Duplicate" onPress={onDuplicate} />
    <ActionRow label="Share" onPress={onShare} />
    <ActionRow label="Import a list…" onPress={onImport} />
    <ActionRow label="Delete list" tone="down" onPress={onDelete} />
  </Sheet>
);

/* ── Import ───────────────────────────────────────────────────────────── */

export const ImportSheet = ({
  visible,
  known,
  onClose,
  onImport,
}: {
  visible: boolean;
  /** Every symbol the catalog lists — an unknown one would fail the whole import. */
  known: ReadonlySet<string>;
  onClose: () => void;
  onImport: (list: SharedList) => Promise<void>;
}): React.JSX.Element => {
  const { colors } = useTheme();
  const [text, setText] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) {
      setText('');
      setName('');
      setError(null);
    }
  }, [visible]);

  const parsed = useMemo((): { list: SharedList; known: string[]; unknown: string[] } | { error: string } | null => {
    if (!text.trim()) return null;
    try {
      const list = parseImport(text);
      return { list, ...splitKnown(list.symbols, known) };
    } catch (e) {
      return { error: (e as Error).message || 'Could not parse import' };
    }
  }, [known, text]);

  useEffect(() => {
    if (parsed && 'list' in parsed) setName(parsed.list.name);
  }, [parsed]);

  const ok = parsed && 'list' in parsed && parsed.known.length > 0;

  const submit = async (): Promise<void> => {
    if (!parsed || !('list' in parsed)) return;
    const refusal = listNameError(name);
    if (refusal) {
      setError(refusal);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onImport({ ...parsed.list, name: name.trim(), symbols: parsed.known });
      onClose();
    } catch (e) {
      setError((e as { message?: string }).message ?? 'Import failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title="Import a watchlist"
      subtitle="Paste a share link or code, or a list of symbols"
      footer={
        <Footer>
          <View style={styles.flex}>
            <Button label="Cancel" variant="secondary" fullWidth onPress={onClose} disabled={busy} />
          </View>
          <View style={styles.flex}>
            <Button label="Import" fullWidth loading={busy} disabled={!ok} onPress={() => void submit()} />
          </View>
        </Footer>
      }
    >
      <TextInput
        value={text}
        onChangeText={setText}
        placeholder="e.g. BTCUSDT, ETHUSDT, EURUSD"
        placeholderTextColor={colors.textTertiary}
        multiline
        autoCapitalize="none"
        autoCorrect={false}
        textAlignVertical="top"
        style={[styles.paste, { color: colors.text, borderColor: colors.border, backgroundColor: colors.surfaceSunken }]}
        accessibilityLabel="Paste to import"
      />
      {parsed && 'error' in parsed ? (
        <AppText variant="caption" tone="down">
          {parsed.error}
        </AppText>
      ) : null}
      {parsed && 'list' in parsed ? (
        <View style={styles.preview}>
          <TextField label="List name" value={name} onChange={(v) => setName(v.slice(0, LIST_NAME_MAX))} />
          <AppText variant="caption">
            <AppText variant="caption" tone="up" weight="700">
              {parsed.known.length}
            </AppText>
            {` symbol${parsed.known.length === 1 ? '' : 's'} ready to import`}
          </AppText>
          {parsed.unknown.length ? (
            <AppText variant="micro" tone="warning">
              {`Not listed here, skipped: ${parsed.unknown.join(', ')}`}
            </AppText>
          ) : null}
        </View>
      ) : null}
      {error ? (
        <AppText variant="caption" tone="down">
          {error}
        </AppText>
      ) : null}
    </Sheet>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  footer: { flexDirection: 'row', gap: spacing.md },
  label: { marginTop: spacing.sm },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  emoji: { width: 44, height: 44, borderRadius: radius.md, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  swatch: { width: 32, height: 32, borderRadius: 16, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  center: { textAlign: 'center', paddingVertical: spacing.lg },
  result: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.sm, borderBottomWidth: StyleSheet.hairlineWidth },
  action: { paddingVertical: spacing.lg, borderBottomWidth: StyleSheet.hairlineWidth },
  paste: { minHeight: 100, borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, padding: spacing.md },
  preview: { gap: spacing.sm },
});
