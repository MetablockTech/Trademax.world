import React, { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, Share, StyleSheet, Switch, TextInput, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';

import { Button } from '@/components/common/Button';
import { Sheet } from '@/components/common/Sheet';
import { AppText } from '@/components/common/Text';
import { CheckGlyph, ChevronGlyph, DownloadGlyph, EyeGlyph, PencilGlyph, SearchGlyph } from '@/components/funds/FundsIcons';
import { CopyButton, FCard, FInput, KV, SelectField, StatusBadge, ViewTitle } from '@/components/funds/FundsUI';
import { spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import { txnNotes } from '@/services/txnNotes';
import { useAccountStore } from '@/store/accountStore';
import { useAuthStore } from '@/store/authStore';
import { useWalletStore } from '@/store/walletStore';
import {
  DATE_PRESETS,
  PAGE_SIZES,
  TYPE_CATEGORIES,
  accountName,
  buildHistoryRows,
  filterHistory,
  fmtTxnDateTime,
  historyCsv,
  moneyIn,
  pageNumbers,
  statusOptionsOf,
  statusTone,
  txnDisplayId,
  type HistoryRow,
} from '@/utils/funds';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Transaction History — the web's TransactionHistory component: deposits,
 * withdrawals and ledger postings in one list, filtered by date range, type,
 * status, account and text; paged; exported as CSV; each row with a detail
 * view and the trader's own private note.
 */
export const HistoryView = memo(function HistoryView() {
  const { colors } = useTheme();
  const deposits = useWalletStore(useShallow((s) => s.deposits));
  const withdrawals = useWalletStore(useShallow((s) => s.withdrawals));
  const ledger = useWalletStore(useShallow((s) => s.ledger));
  const loaded = useWalletStore((s) => s.loaded);
  const accounts = useAccountStore(useShallow((s) => s.accounts));
  const userId = useAuthStore((s) => s.user?.id ?? '');

  const [range, setRange] = useState('all');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [accountId, setAccountId] = useState('all');
  const [search, setSearch] = useState('');
  const [types, setTypes] = useState<readonly string[] | null>(null);
  const [statuses, setStatuses] = useState<readonly string[] | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [detail, setDetail] = useState<HistoryRow | null>(null);

  useEffect(() => {
    let cancelled = false;
    void txnNotes.load(userId).then((n) => {
      if (!cancelled) setNotes(n);
    });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  const saveNote = useCallback(
    (id: string, value: string) => {
      setNotes((prev) => {
        const next = { ...prev };
        if (value) next[id] = value;
        else delete next[id];
        void txnNotes.save(userId, next);
        return next;
      });
      setEditing(null);
    },
    [userId],
  );

  const rows = useMemo(() => buildHistoryRows(deposits, withdrawals, ledger), [deposits, ledger, withdrawals]);
  const statusOptions = useMemo(() => statusOptionsOf(rows), [rows]);
  const effTypes = types ?? TYPE_CATEGORIES;
  const effStatuses = statuses ?? statusOptions;
  // A half-typed custom date is not a bound yet.
  const effCustom = useMemo(
    () => ({ from: DATE.test(custom.from) ? custom.from : '', to: DATE.test(custom.to) ? custom.to : '' }),
    [custom],
  );

  // Custom dates apply only while Custom Range is the choice. The web passes
  // them always, so after switching back to "All Time" its list stays
  // narrowed by dates that are no longer on screen.
  const filtered = useMemo(
    () =>
      filterHistory(rows, {
        range,
        custom: range === 'custom' ? effCustom : { from: '', to: '' },
        accountId,
        types: effTypes,
        statuses: effStatuses,
        search,
      }),
    [accountId, effCustom, effStatuses, effTypes, range, rows, search],
  );

  // Back to the first page whenever a filter changes.
  useEffect(() => {
    setPage(1);
  }, [range, effCustom, accountId, search, types, statuses, pageSize]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const current = Math.min(page, totalPages);
  const pageRows = filtered.slice((current - 1) * pageSize, current * pageSize);

  const exportCsv = useCallback(async () => {
    await Share.share({
      title: `transactions-${new Date().toISOString().slice(0, 10)}.csv`,
      message: historyCsv(filtered, notes),
    });
  }, [filtered, notes]);

  const accountOptions = useMemo(
    () => [
      { value: 'all', label: 'All Accounts' },
      ...accounts.map((a) => ({
        value: a.id,
        label: accountName(a),
        sub: a.accountNumber !== accountName(a) ? a.accountNumber : undefined,
      })),
    ],
    [accounts],
  );

  return (
    <View style={styles.stack}>
      <ViewTitle
        title="Transaction History"
        subtitle="View and manage all your transactions in one place."
        right={
          <Pressable
            onPress={() => void exportCsv()}
            style={[styles.export, { borderColor: colors.border }]}
            accessibilityRole="button"
            accessibilityLabel="Export CSV"
          >
            <DownloadGlyph color={colors.text} size={14} />
            <AppText variant="caption" weight="700">
              Export
            </AppText>
          </Pressable>
        }
      />

      <FCard>
        <SelectField
          label="Date Range"
          value={range}
          options={DATE_PRESETS.map((p) => ({ value: p.key, label: p.label }))}
          onChange={setRange}
          sheetTitle="Select Date Range"
        />
        {range === 'custom' ? (
          <View style={styles.row2}>
            <View style={styles.flex}>
              <FInput label="From" value={custom.from} onChange={(v) => setCustom((c) => ({ ...c, from: v }))} placeholder="YYYY-MM-DD" keyboardType="numbers-and-punctuation" maxLength={10} mono />
            </View>
            <View style={styles.flex}>
              <FInput label="To" value={custom.to} onChange={(v) => setCustom((c) => ({ ...c, to: v }))} placeholder="YYYY-MM-DD" keyboardType="numbers-and-punctuation" maxLength={10} mono />
            </View>
          </View>
        ) : null}
        <View style={styles.row2}>
          <View style={styles.flex}>
            <MultiSelect label="Transaction Type" title="Select Transaction Type" options={TYPE_CATEGORIES} selected={effTypes} onChange={setTypes} />
          </View>
          <View style={styles.flex}>
            <MultiSelect label="Status" title="Select Status" options={statusOptions} selected={effStatuses} onChange={setStatuses} dot />
          </View>
        </View>
        <SelectField label="Accounts" value={accountId} options={accountOptions} onChange={setAccountId} sheetTitle="Select Account" />
        <FInput
          value={search}
          onChange={setSearch}
          placeholder="Search by ID, description…"
          left={<SearchGlyph color={colors.textTertiary} size={16} />}
        />
      </FCard>

      {!loaded ? (
        <AppText variant="caption" tone="tertiary" style={styles.center}>
          Loading…
        </AppText>
      ) : filtered.length === 0 ? (
        <FCard>
          <AppText variant="caption" tone="tertiary" style={styles.center}>
            No transactions match your filters
          </AppText>
        </FCard>
      ) : (
        <>
          {pageRows.map((r) => (
            <HistoryCard
              key={`${r.kind}-${r.id}`}
              row={r}
              note={notes[r.id]}
              editing={editing === r.id}
              onEdit={() => setEditing(r.id)}
              onSaveNote={(v) => saveNote(r.id, v)}
              onCancelNote={() => setEditing(null)}
              onDetails={() => setDetail(r)}
            />
          ))}

          <FCard>
            <AppText variant="caption" tone="tertiary" style={styles.center}>
              Showing {(current - 1) * pageSize + 1} to {Math.min(current * pageSize, filtered.length)} of {filtered.length} entries
            </AppText>
            <View style={styles.pager}>
              <Pager label="‹" disabled={current === 1} onPress={() => setPage(current - 1)} />
              {pageNumbers(totalPages, current).map((p, i) =>
                p === '…' ? (
                  <AppText key={`gap-${i}`} variant="caption" tone="tertiary" style={styles.gap}>
                    …
                  </AppText>
                ) : (
                  <Pager key={p} label={String(p)} active={p === current} onPress={() => setPage(p)} />
                ),
              )}
              <Pager label="›" disabled={current === totalPages} onPress={() => setPage(current + 1)} />
            </View>
            <SelectField
              value={String(pageSize)}
              options={PAGE_SIZES.map((n) => ({ value: String(n), label: `${n} per page` }))}
              onChange={(v) => setPageSize(Number(v))}
              sheetTitle="Rows per page"
            />
          </FCard>
        </>
      )}

      {detail ? <DetailsSheet row={detail} onClose={() => setDetail(null)} /> : null}
    </View>
  );
});

const HistoryCard = memo(function HistoryCard({
  row,
  note,
  editing,
  onEdit,
  onSaveNote,
  onCancelNote,
  onDetails,
}: {
  row: HistoryRow;
  note: string | undefined;
  editing: boolean;
  onEdit: () => void;
  onSaveNote: (value: string) => void;
  onCancelNote: () => void;
  onDetails: () => void;
}) {
  const { colors } = useTheme();
  const [draft, setDraft] = useState(note ?? '');
  useEffect(() => {
    if (editing) setDraft(note ?? '');
  }, [editing, note]);

  const sign = row.amount > 0 ? '+' : row.amount < 0 ? '-' : '';
  const tone = row.amount > 0 ? 'up' : row.amount < 0 ? 'down' : 'secondary';
  const id = txnDisplayId(row.id);

  return (
    <FCard style={styles.card}>
      <View style={styles.top}>
        <View style={styles.flex}>
          <AppText variant="label" weight="700">
            {row.type}
          </AppText>
          <AppText variant="caption" tone="tertiary" numeric>
            {fmtTxnDateTime(row.date)}
          </AppText>
        </View>
        <View style={styles.right}>
          <AppText variant="label" weight="700" tone={tone} numeric>
            {sign}
            {moneyIn(Math.abs(row.amount), row.currency)}
          </AppText>
          <StatusBadge status={row.status} raw />
        </View>
      </View>

      <View style={styles.idRow}>
        <AppText variant="caption" numeric tone="secondary">
          {id}
        </AppText>
        <CopyButton value={id} label="Transaction ID" />
      </View>

      <View style={styles.meta}>
        <Meta label="Method" value={row.method} />
        <Meta label="Currency" value={row.currency} />
        <Meta label="From" value={row.receivedFrom.replace(/\n/g, ' · ')} />
        <Meta label="To" value={row.destination.replace(/\n/g, ' · ')} />
      </View>
      <AppText variant="caption" tone="secondary" numberOfLines={2}>
        {row.description}
      </AppText>

      {editing ? (
        <View style={[styles.noteEdit, { borderColor: colors.accent }]}>
          <TextInput
            value={draft}
            onChangeText={setDraft}
            autoFocus
            placeholder="Your note"
            placeholderTextColor={colors.textTertiary}
            style={[styles.noteInput, { color: colors.text }]}
            onSubmitEditing={() => onSaveNote(draft.trim())}
            returnKeyType="done"
            maxLength={200}
          />
          <Pressable onPress={() => onSaveNote(draft.trim())} hitSlop={8} accessibilityLabel="Save note">
            <CheckGlyph color={colors.up} size={16} />
          </Pressable>
          <Pressable onPress={onCancelNote} hitSlop={8} accessibilityLabel="Cancel">
            <AppText variant="caption" tone="tertiary" weight="700">
              ✕
            </AppText>
          </Pressable>
        </View>
      ) : note ? (
        <AppText variant="caption" tone="accent">
          Note: {note}
        </AppText>
      ) : null}

      <View style={styles.actions}>
        <Pressable onPress={onEdit} style={[styles.action, { borderColor: colors.border }]} accessibilityRole="button" accessibilityLabel={note ? 'Edit note' : 'Add note'}>
          <PencilGlyph color={note ? colors.accent : colors.textTertiary} size={13} />
          <AppText variant="caption" tone={note ? 'accent' : 'secondary'} weight="600">
            {note ? 'Edit note' : 'Add note'}
          </AppText>
        </Pressable>
        <Pressable onPress={onDetails} style={[styles.action, { borderColor: colors.border }]} accessibilityRole="button" accessibilityLabel="View details">
          <EyeGlyph color={colors.textTertiary} size={13} />
          <AppText variant="caption" tone="secondary" weight="600">
            Details
          </AppText>
        </Pressable>
      </View>
    </FCard>
  );
});

const Meta = ({ label, value }: { label: string; value: string }): React.JSX.Element => (
  <View style={styles.metaCell}>
    <AppText variant="micro" tone="tertiary" weight="700" uppercase>
      {label}
    </AppText>
    <AppText variant="caption" numberOfLines={2}>
      {value}
    </AppText>
  </View>
);

const Pager = ({ label, active = false, disabled = false, onPress }: { label: string; active?: boolean; disabled?: boolean; onPress: () => void }): React.JSX.Element => {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={[
        styles.page,
        { backgroundColor: active ? colors.accent : 'transparent', borderColor: active ? colors.accent : colors.border, opacity: disabled ? 0.4 : 1 },
      ]}
    >
      <AppText variant="caption" weight="700" style={{ color: active ? colors.onAccent : colors.textSecondary }}>
        {label}
      </AppText>
    </Pressable>
  );
};

/** The web's multi-select dropdown: a summary, then Select All and a switch per option. */
const MultiSelect = memo(function MultiSelect({
  label,
  title,
  options,
  selected,
  onChange,
  dot = false,
}: {
  label: string;
  title: string;
  options: readonly string[];
  selected: readonly string[];
  onChange: (next: string[]) => void;
  dot?: boolean;
}) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const all = options.length > 0 && selected.length === options.length;
  const summary =
    options.length === 0 ? 'None' : all ? `All Selected (${options.length})` : selected.length === 0 ? 'None Selected' : `${selected.length} Selected`;
  const toggle = (o: string): void =>
    onChange(selected.includes(o) ? selected.filter((x) => x !== o) : [...selected, o]);
  const dotColor = (s: string): string => ({ up: colors.up, down: colors.down, warning: colors.warning, accent: colors.accent, secondary: colors.textTertiary })[statusTone(s)];

  return (
    <View style={styles.field}>
      <AppText variant="micro" tone="tertiary" weight="700" uppercase>
        {label}
      </AppText>
      <Pressable onPress={() => setOpen(true)} style={[styles.trigger, { borderColor: colors.border, backgroundColor: colors.surface }]} accessibilityRole="button" accessibilityLabel={label}>
        <AppText variant="label" weight="600" numberOfLines={1} style={styles.flex}>
          {summary}
        </AppText>
        <ChevronGlyph color={colors.textTertiary} size={14} />
      </Pressable>
      {open ? (
        <Sheet visible onClose={() => setOpen(false)} title={title} footer={<Button label="Done" onPress={() => setOpen(false)} />}>
          <View style={[styles.optRow, { borderBottomColor: colors.border }]}>
            <AppText variant="label" weight="700" style={styles.flex}>
              Select All
            </AppText>
            <Switch value={all} onValueChange={() => onChange(all ? [] : [...options])} trackColor={{ false: colors.borderStrong, true: colors.accent }} thumbColor={colors.surface} />
          </View>
          {options.map((o) => (
            <View key={o} style={styles.optRow}>
              {dot ? <View style={[styles.dot, { backgroundColor: dotColor(o) }]} /> : null}
              <AppText variant="label" style={styles.flex}>
                {o}
              </AppText>
              <Switch value={selected.includes(o)} onValueChange={() => toggle(o)} trackColor={{ false: colors.borderStrong, true: colors.accent }} thumbColor={colors.surface} />
            </View>
          ))}
        </Sheet>
      ) : null}
    </View>
  );
});

const DetailsSheet = ({ row, onClose }: { row: HistoryRow; onClose: () => void }): React.JSX.Element => {
  const sign = row.amount > 0 ? '+' : row.amount < 0 ? '-' : '';
  return (
    <Sheet visible onClose={onClose} title="Transaction Details" footer={<Button label="Close" variant="secondary" onPress={onClose} />}>
      <View style={styles.details}>
        <KV label="Transaction ID" value={txnDisplayId(row.id)} mono />
        <KV label="Date & Time" value={fmtTxnDateTime(row.date)} mono />
        <KV label="Type" value={row.type} />
        <KV label="Amount" value={`${sign}${moneyIn(Math.abs(row.amount), row.currency)}`} mono strong />
        <KV label="Currency" value={row.currency} />
        <KV label="Status" value={row.status} />
        <KV label="Payment Method" value={row.method} />
        <KV label="Received From" value={row.receivedFrom.replace(/\n/g, ' · ')} />
        <KV label="Destination" value={row.destination.replace(/\n/g, ' · ')} />
        <KV label="Description" value={row.description} />
      </View>
    </Sheet>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  stack: { gap: spacing.lg },
  center: { textAlign: 'center' },
  row2: { flexDirection: 'row', gap: spacing.md },
  export: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, borderWidth: 1, borderRadius: 10, paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
  card: { gap: spacing.md },
  top: { flexDirection: 'row', gap: spacing.md },
  right: { alignItems: 'flex-end', gap: spacing.xs },
  idRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  meta: { flexDirection: 'row', flexWrap: 'wrap', rowGap: spacing.sm },
  metaCell: { width: '50%', paddingRight: spacing.md, gap: 1 },
  noteEdit: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, borderWidth: 1, borderRadius: 8, paddingHorizontal: spacing.md },
  noteInput: { flex: 1, paddingVertical: spacing.sm, fontSize: 13 },
  actions: { flexDirection: 'row', gap: spacing.md },
  action: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, borderWidth: 1, borderRadius: 8, paddingHorizontal: spacing.md, paddingVertical: spacing.xs },
  pager: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center', gap: spacing.xs },
  page: { minWidth: 32, height: 32, borderRadius: 8, borderWidth: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.sm },
  gap: { paddingHorizontal: spacing.xs },
  field: { gap: spacing.xs },
  trigger: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, borderWidth: 1, borderRadius: 10, paddingHorizontal: spacing.lg, height: 44 },
  optRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.md, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: 'transparent' },
  dot: { width: 10, height: 10, borderRadius: 5 },
  details: { gap: spacing.md },
});
