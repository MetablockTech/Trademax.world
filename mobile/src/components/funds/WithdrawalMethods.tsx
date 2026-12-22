import React, { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';

import { Button } from '@/components/common/Button';
import { Sheet } from '@/components/common/Sheet';
import { AppText } from '@/components/common/Text';
import { spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import { useToastStore } from '@/store/toastStore';
import { useWalletStore } from '@/store/walletStore';
import type { WithdrawalMethod } from '@/types/wallet';
import { addMethodBody, addMethodReady, statusTone, verifiedMethods, type PayoutType } from '@/utils/funds';

import { MethodsGlyph, PlusGlyph } from './FundsIcons';
import {
  ChoiceCard,
  FCard,
  FInput,
  IconBadge,
  LinkText,
  Notice,
  SelectField,
  TINT,
  Tag,
  ViewTitle,
} from './FundsUI';

/**
 * Verified withdrawal destinations — the list-and-add view and the picker the
 * three withdrawal flows share.
 *
 * The server only ever returns MASKED destinations: a withdrawal names a
 * method by id, so the phone has no reason to hold an account number, and
 * what it never holds cannot leak from it. That is also why there is no edit:
 * a verified destination is replaced (archive, add, re-verify), never
 * rewritten, because rewriting is exactly the attack verification stops.
 */

const TYPES: readonly { value: PayoutType; label: string }[] = [
  { value: 'BANK', label: 'Bank Account' },
  { value: 'UPI', label: 'UPI ID' },
  { value: 'CRYPTO', label: 'Crypto Wallet' },
];

const NETWORKS = [
  { value: '', label: 'Select…' },
  { value: 'TRC20', label: 'TRC20' },
  { value: 'ERC20', label: 'ERC20' },
  { value: 'BEP20', label: 'BEP20' },
] as const;

/** The full management view — list and add. */
export const WithdrawalMethodsView = memo(function WithdrawalMethodsView() {
  const { colors } = useTheme();
  const methods = useWalletStore(useShallow((s) => s.methods));
  const loaded = useWalletStore((s) => s.methodsLoaded);
  const loadMethods = useWalletStore((s) => s.loadMethods);
  const remove = useWalletStore((s) => s.removeWithdrawalMethod);
  const busy = useWalletStore((s) => s.submitting);
  const show = useToastStore((s) => s.show);

  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<WithdrawalMethod | null>(null);

  useEffect(() => {
    void loadMethods();
  }, [loadMethods]);

  const onRemove = useCallback(async () => {
    if (!removing) return;
    try {
      await remove(removing.id);
      show({ tone: 'accent', title: 'Removed' });
      setRemoving(null);
    } catch (e) {
      show({ tone: 'down', title: 'Not removed', message: (e as { message?: string }).message });
    }
  }, [remove, removing, show]);

  return (
    <View style={styles.stack}>
      <ViewTitle
        title="Withdrawal Methods"
        subtitle="Funds can only be sent to a destination you have registered and had verified."
        right={<Button label="+ Add Method" size="sm" onPress={() => setAdding(true)} />}
      />

      {adding ? <AddMethodPanel onClose={() => setAdding(false)} /> : null}

      {!loaded ? (
        <AppText variant="caption" tone="tertiary">
          Loading…
        </AppText>
      ) : methods.length === 0 ? (
        <FCard style={styles.center}>
          <IconBadge tint={TINT.blue} size={44}>
            <MethodsGlyph color={TINT.blue} size={20} />
          </IconBadge>
          <AppText variant="label" weight="700">
            No withdrawal methods yet
          </AppText>
          <AppText variant="caption" tone="tertiary" style={styles.centerText}>
            Add a bank account, UPI ID or crypto wallet and have it verified before requesting a withdrawal.
          </AppText>
        </FCard>
      ) : (
        methods.map((m) => (
          <FCard key={m.id} style={styles.row}>
            <View style={styles.flex}>
              <View style={styles.inline}>
                <AppText variant="label" weight="700" numberOfLines={1} style={styles.shrink}>
                  {m.label ?? m.masked ?? m.type}
                </AppText>
                <Tag label={m.status} tone={statusTone(m.status)} />
              </View>
              <AppText variant="caption" tone="tertiary" numeric>
                {m.type} · {m.masked ?? '—'}
              </AppText>
              {m.status === 'REJECTED' && m.rejectionReason ? (
                <AppText variant="caption" tone="down">
                  {m.rejectionReason}
                </AppText>
              ) : null}
              {m.status === 'PENDING' ? (
                <AppText variant="caption" tone="warning">
                  Awaiting verification — it cannot receive money yet.
                </AppText>
              ) : null}
            </View>
            <LinkText label="Remove" tone="secondary" onPress={() => setRemoving(m)} />
          </FCard>
        ))
      )}

      {removing ? (
        <Sheet
          visible
          onClose={() => setRemoving(null)}
          title={`Remove ${removing.label ?? 'this method'}?`}
          subtitle="Existing withdrawal requests to it are unaffected."
          footer={
            <View style={styles.footer}>
              <Button label="Cancel" variant="secondary" onPress={() => setRemoving(null)} style={styles.flex} />
              <Button label="Remove" variant="danger" onPress={() => void onRemove()} loading={busy} style={styles.flex} />
            </View>
          }
        >
          <AppText variant="body" tone="secondary">
            {removing.type} · {removing.masked ?? '—'}
          </AppText>
          <View style={[styles.hr, { backgroundColor: colors.border }]} />
          <AppText variant="caption" tone="tertiary">
            It is archived, not erased: past withdrawals keep pointing at where their money went.
          </AppText>
        </Sheet>
      ) : null}
    </View>
  );
});

/**
 * The web's "Add Withdrawal Method" modal, laid out inline: five text fields
 * in a bottom sheet would sit under the keyboard, where in the hub's own
 * scroll they stay above it.
 */
export const AddMethodPanel = memo(function AddMethodPanel({ onClose }: { onClose: () => void }) {
  const { colors } = useTheme();
  const add = useWalletStore((s) => s.addWithdrawalMethod);
  const busy = useWalletStore((s) => s.submitting);
  const show = useToastStore((s) => s.show);
  const [type, setType] = useState<PayoutType>('BANK');
  const [form, setForm] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const set = (k: string) => (v: string): void => setForm((f) => ({ ...f, [k]: v }));

  const ready = useMemo(() => addMethodReady(type, form), [form, type]);

  const submit = useCallback(async () => {
    if (!ready) return;
    setError(null);
    try {
      await add(addMethodBody(type, form));
      show({ tone: 'accent', title: 'Added — pending verification' });
      onClose();
    } catch (e) {
      setError((e as { message?: string }).message ?? 'Could not add this method.');
    }
  }, [add, form, onClose, ready, show, type]);

  return (
    <FCard border={colors.accent}>
      <View>
        <AppText variant="heading" weight="700">
          Add Withdrawal Method
        </AppText>
        <AppText variant="caption" tone="tertiary">
          It will be reviewed before you can withdraw to it. Details cannot be changed once verified — you would add a
          new method instead.
        </AppText>
      </View>
      <View style={styles.form}>
        {error ? <Notice tone="danger">{error}</Notice> : null}
        <SelectField
          label="Type"
          value={type}
          options={TYPES}
          onChange={(t) => {
            setType(t);
            setForm({});
            setError(null);
          }}
        />
        <FInput label="Label (optional)" value={form.label ?? ''} onChange={set('label')} placeholder="Salary account" autoCapitalize="words" />
        {type === 'BANK' ? (
          <>
            <FInput label="Account holder name" value={form.accountHolderName ?? ''} onChange={set('accountHolderName')} autoCapitalize="words" />
            <FInput label="Bank name" value={form.bankName ?? ''} onChange={set('bankName')} autoCapitalize="words" />
            <FInput label="Account number" value={form.accountNumber ?? ''} onChange={set('accountNumber')} keyboardType="number-pad" mono />
            <FInput label="IFSC" value={form.ifsc ?? ''} onChange={set('ifsc')} autoCapitalize="characters" placeholder="HDFC0001234" mono />
          </>
        ) : null}
        {type === 'UPI' ? (
          <FInput label="UPI ID" value={form.upiId ?? ''} onChange={set('upiId')} placeholder="name@bank" />
        ) : null}
        {type === 'CRYPTO' ? (
          <>
            <SelectField label="Network" value={form.network ?? ''} options={NETWORKS} onChange={set('network')} />
            <FInput label="Wallet address" value={form.walletAddress ?? ''} onChange={set('walletAddress')} mono />
            {/* Said plainly because it is the one mistake with no remedy. */}
            <Notice tone="warning">
              Check the address and the network. A crypto transfer to the wrong one cannot be reversed by anyone.
            </Notice>
          </>
        ) : null}
      </View>
      <View style={styles.footer}>
        <Button label="Cancel" variant="secondary" onPress={onClose} style={styles.flex} />
        <Button label={busy ? 'Adding…' : 'Add for verification'} onPress={() => void submit()} disabled={!ready} loading={busy} style={styles.flex} />
      </View>
    </FCard>
  );
});

/**
 * The picker for a withdrawal. Shows ONLY verified methods — an unverified one
 * is not merely disabled but absent, because the server would refuse it and
 * offering it invites a confusing failure at submit.
 *
 * `allowTypes` narrows that to the rails still paying out: a method can be
 * verified and still be unusable because the platform closed its rail.
 */
export const WithdrawalMethodPicker = memo(function WithdrawalMethodPicker({
  value,
  onChange,
  onManage,
  allowTypes,
  emptyNote,
}: {
  value: string;
  onChange: (id: string) => void;
  onManage: () => void;
  allowTypes?: readonly string[];
  /** Said instead of the default when the list is narrowed for a reason of the caller's. */
  emptyNote?: string;
}) {
  const methods = useWalletStore(useShallow((s) => s.methods));
  const loaded = useWalletStore((s) => s.methodsLoaded);
  const loadMethods = useWalletStore((s) => s.loadMethods);
  const verified = useMemo(() => verifiedMethods(methods, allowTypes), [allowTypes, methods]);
  const ids = verified.map((m) => m.id).join(',');

  // The hub's load marks methods loaded only when that one read succeeds. If
  // it failed, ask again here — otherwise this sat on "Loading methods…"
  // with Continue disabled until the trader happened to pull to refresh.
  // `loadMethods` settles the flag either way, so this runs at most once.
  useEffect(() => {
    if (!loaded) void loadMethods();
  }, [loaded, loadMethods]);

  // Also clears a selection that has just stopped qualifying — otherwise the
  // form keeps submitting a method the picker no longer shows.
  useEffect(() => {
    if (verified.some((m) => m.id === value)) return;
    onChange(verified[0]?.id ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids, value]);

  if (!loaded) {
    return (
      <AppText variant="caption" tone="tertiary">
        Loading methods…
      </AppText>
    );
  }

  if (verified.length === 0) {
    const closedRail = !!allowTypes && methods.some((m) => m.status === 'VERIFIED');
    return (
      <Notice tone="warning" title="No verified withdrawal method available.">
        <View style={styles.pickerEmpty}>
          <AppText variant="caption" tone="secondary">
            {emptyNote ??
              (closedRail
                ? 'Your verified methods use a payout rail that is currently closed. Add one on another rail, or try again later.'
                : 'Add a withdrawal method and have it verified before requesting a withdrawal.')}
          </AppText>
          <Button label="Add Withdrawal Method" size="sm" onPress={onManage} style={styles.selfStart} />
        </View>
      </Notice>
    );
  }

  return (
    <View style={styles.list}>
      {verified.map((m) => (
        <ChoiceCard
          key={m.id}
          selected={m.id === value}
          onPress={() => onChange(m.id)}
          title={m.label ?? m.masked ?? m.type}
          sub={`${m.type} · ${m.masked ?? '—'}`}
          badge={<Tag label="Verified" tone="up" />}
        />
      ))}
      <LinkText label="+ Manage withdrawal methods" onPress={onManage} />
    </View>
  );
});

/** The add button the web puts on its methods view, for callers that need one inline. */
export const AddMethodButton = ({ onPress }: { onPress: () => void }): React.JSX.Element => {
  const { colors } = useTheme();
  return (
    <View style={styles.inline}>
      <PlusGlyph color={colors.accent} size={14} />
      <LinkText label="Add a withdrawal method" onPress={onPress} />
    </View>
  );
};

const styles = StyleSheet.create({
  stack: { gap: spacing.lg },
  flex: { flex: 1, minWidth: 0 },
  shrink: { flexShrink: 1 },
  inline: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  center: { alignItems: 'center' },
  centerText: { textAlign: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.lg, paddingVertical: spacing.lg },
  footer: { flexDirection: 'row', gap: spacing.md },
  form: { gap: spacing.lg },
  hr: { height: StyleSheet.hairlineWidth, marginVertical: spacing.md },
  list: { gap: spacing.md },
  pickerEmpty: { gap: spacing.md, marginTop: spacing.xs },
  selfStart: { alignSelf: 'flex-start' },
});
