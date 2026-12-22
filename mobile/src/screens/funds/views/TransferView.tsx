import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Image, Pressable, StyleSheet, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';

import { walletApi } from '@/api/wallet.api';
import { Button } from '@/components/common/Button';
import { Segmented } from '@/components/common/Controls';
import { Sheet } from '@/components/common/Sheet';
import { AppText } from '@/components/common/Text';
import { InOutGlyph } from '@/components/funds/FundsIcons';
import {
  AmountField,
  FCard,
  FInput,
  Initials,
  KV,
  Notice,
  SelectField,
  TINT,
  ViewTitle,
} from '@/components/funds/FundsUI';
import { spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import { useAccountStore } from '@/store/accountStore';
import { useToastStore } from '@/store/toastStore';
import { useWalletStore } from '@/store/walletStore';
import type { Recipient, TransferSettings } from '@/types/wallet';
import {
  MAIN_WALLET_ID,
  TRANSFER_CURRENCIES,
  accountName,
  isPractice,
  isUserWallet,
  moneyIn,
  peerQuote,
  sourceFree,
  transferOptions,
} from '@/utils/funds';

type Mode = 'self' | 'user';

/**
 * Transfer Funds — the web's TransferView. Between the trader's own accounts
 * (and the Main and Bonus wallets), or to another registered user by their
 * public User ID.
 */
export const TransferView = memo(function TransferView() {
  const [mode, setMode] = useState<Mode>('self');
  return (
    <View style={styles.stack}>
      <ViewTitle
        title="Transfer Funds"
        subtitle={
          mode === 'self'
            ? 'Move funds instantly between your trading and funding accounts.'
            : 'Send funds directly to another registered user using the internal wallet ledger.'
        }
      />
      <Segmented
        options={[
          { value: 'self', label: 'Between my accounts' },
          { value: 'user', label: 'Send to another user' },
        ]}
        value={mode}
        onChange={setMode}
      />
      {mode === 'self' ? <SelfTransfer /> : <PeerTransfer />}
    </View>
  );
});

const SelfTransfer = memo(function SelfTransfer() {
  const { colors } = useTheme();
  const accounts = useAccountStore(useShallow((s) => s.accounts));
  const balances = useWalletStore(useShallow((s) => s.balances));
  const main = useWalletStore((s) => s.main);
  const bonus = useWalletStore((s) => s.bonus);
  const transfer = useWalletStore((s) => s.transfer);
  const busy = useWalletStore((s) => s.submitting);
  const show = useToastStore((s) => s.show);

  const live = useMemo(() => accounts.filter((a) => !isPractice(a.accountType)), [accounts]);
  const options = useMemo(() => transferOptions(accounts), [accounts]);

  const [from, setFrom] = useState(live[0]?.id ?? '');
  const [to, setTo] = useState(live[1]?.id ?? live[0]?.id ?? '');
  const [currency, setCurrency] = useState<string>('USD');
  const [amount, setAmount] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Accounts arrive after the view mounts; seed the pickers the first time.
  useEffect(() => {
    const first = live[0];
    if (!first) return;
    setFrom((cur) => (cur && (isUserWallet(cur) || live.some((a) => a.id === cur)) ? cur : first.id));
    setTo((cur) => (cur && (isUserWallet(cur) || live.some((a) => a.id === cur)) ? cur : (live[1]?.id ?? first.id)));
  }, [live]);

  const pick = (setter: (v: string) => void) => (v: string): void => {
    setter(v);
    // The Main and Bonus wallets are USD-only.
    if (isUserWallet(v)) setCurrency('USD');
  };

  const free = sourceFree({ from, currency, balances, main, bonus });
  const n = Number(amount) || 0;
  const overBudget = n > free;
  const usdOnly = (isUserWallet(from) || isUserWallet(to)) && currency !== 'USD';
  const same = !!from && from === to;
  const canReview = !!from && !!to && !same && n > 0 && !overBudget && !usdOnly;

  const label = (id: string): string => options.find((o) => o.id === id)?.label.split(' · ')[0] ?? id;

  const submit = useCallback(async () => {
    setError(null);
    try {
      await transfer({ fromAccountId: from, toAccountId: to, currency, amount });
      show({ tone: 'accent', title: 'Transfer completed' });
      setAmount('');
      setConfirm(false);
    } catch (e) {
      setConfirm(false);
      setError((e as { message?: string }).message ?? 'The transfer did not go through.');
    }
  }, [amount, currency, from, show, to, transfer]);

  const selectOptions = options.map((o) => ({ value: o.id, label: o.label }));

  return (
    <FCard>
      {error ? <Notice tone="danger">{error}</Notice> : null}
      {to !== MAIN_WALLET_ID ? (
        <Pressable
          onPress={() => {
            if (from === MAIN_WALLET_ID) setFrom(live[0]?.id ?? '');
            setTo(MAIN_WALLET_ID);
            setCurrency('USD');
          }}
          style={({ pressed }) => [styles.quick, { borderColor: colors.accent, backgroundColor: colors.accentSoft, opacity: pressed ? 0.8 : 1 }]}
          accessibilityRole="button"
        >
          <InOutGlyph color={colors.accent} size={16} />
          <AppText variant="label" tone="accent" weight="700">
            Transfer to Main Wallet
          </AppText>
        </Pressable>
      ) : null}

      <SelectField label="From" value={from} options={selectOptions} onChange={pick(setFrom)} sheetTitle="Transfer from" />
      {from ? (
        <AppText variant="caption" tone="tertiary">
          {isUserWallet(from) ? 'Balance' : 'Free'}:{' '}
          <AppText variant="caption" tone="up" weight="700" numeric>
            {moneyIn(free, isUserWallet(from) ? 'USD' : currency)}
          </AppText>
        </AppText>
      ) : null}
      <SelectField label="To" value={to} options={selectOptions} onChange={pick(setTo)} sheetTitle="Transfer to" />

      <SelectField
        label="Currency"
        value={currency}
        options={TRANSFER_CURRENCIES.map((c) => ({ value: c, label: c }))}
        onChange={setCurrency}
      />
      <AmountField value={amount} onChange={setAmount} currency={currency} error={overBudget ? 'Exceeds source account balance' : null} />

      {same ? (
        <AppText variant="caption" tone="down" weight="600">
          Source and destination must be different accounts.
        </AppText>
      ) : null}
      {usdOnly ? (
        <AppText variant="caption" tone="warning" weight="600">
          Main / Bonus Wallet only supports USD. Currency switched automatically.
        </AppText>
      ) : null}

      <Button label="Review Transfer →" onPress={() => setConfirm(true)} disabled={!canReview} size="lg" />

      {confirm ? (
        <Sheet
          visible
          onClose={() => setConfirm(false)}
          title="Confirm Transfer"
          footer={
            <View style={styles.row2}>
              <Button label="Cancel" variant="secondary" onPress={() => setConfirm(false)} style={styles.flex} />
              <Button label={busy ? 'Transferring…' : 'Confirm Transfer'} onPress={() => void submit()} loading={busy} style={styles.flex} />
            </View>
          }
        >
          <AppText variant="body" tone="secondary">
            Move{' '}
            <AppText variant="body" weight="700" numeric>
              {moneyIn(amount || '0', currency)}
            </AppText>{' '}
            from <AppText variant="body" weight="700">{label(from)}</AppText> to{' '}
            <AppText variant="body" weight="700">{label(to)}</AppText>?
          </AppText>
        </Sheet>
      ) : null}
    </FCard>
  );
});

const DEFAULT_SETTINGS: TransferSettings = { enabled: true, min: 0, max: 0, feePercent: 0 };

/**
 * Peer-to-peer. The recipient is found by their permanent User ID only
 * (e.g. USR100245), searched 250 ms after typing stops. The fee is added ON
 * TOP, and the total is what must be free.
 */
const PeerTransfer = memo(function PeerTransfer() {
  const { colors } = useTheme();
  const accounts = useAccountStore(useShallow((s) => s.accounts));
  const balances = useWalletStore(useShallow((s) => s.balances));
  const main = useWalletStore((s) => s.main);
  const transferToUser = useWalletStore((s) => s.transferToUser);
  const busy = useWalletStore((s) => s.submitting);
  const show = useToastStore((s) => s.show);

  const live = useMemo(() => accounts.filter((a) => !isPractice(a.accountType)), [accounts]);
  const fromOptions = useMemo(
    () => [
      ...live.map((a) => ({ value: a.id, label: `${accountName(a)} · ${a.accountType}` })),
      { value: MAIN_WALLET_ID, label: 'Main Wallet · USD' },
    ],
    [live],
  );

  const [fromId, setFromId] = useState(live[0]?.id ?? MAIN_WALLET_ID);
  const [currency, setCurrency] = useState<string>(live[0]?.baseCurrency ?? 'USD');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Recipient[]>([]);
  const [searching, setSearching] = useState(false);
  const [recipient, setRecipient] = useState<Recipient | null>(null);
  const [settings, setSettings] = useState<TransferSettings>(DEFAULT_SETTINGS);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isMain = fromId === MAIN_WALLET_ID;

  // The admin's limits, for the hints and the fee preview. A failed read
  // keeps the permissive defaults — the server enforces the caps regardless.
  useEffect(() => {
    let cancelled = false;
    walletApi.transferSettings().then(
      (s) => {
        if (!cancelled) setSettings(s);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, []);

  // Accounts can arrive after this panel mounts, leaving it on the Main
  // Wallet fallback. Move to the first live account once — unless the trader
  // has already chosen a source themselves.
  const touched = useRef(false);
  useEffect(() => {
    const first = live[0];
    if (touched.current || !first || fromId !== MAIN_WALLET_ID) return;
    setFromId(first.id);
    setCurrency(first.baseCurrency || 'USD');
  }, [fromId, live]);

  // Debounced search, so "U", "US", "USR" do not each hit the server.
  useEffect(() => {
    const q = query.trim();
    if (recipient) return undefined;
    if (q.length < 2) {
      setResults([]);
      setSearching(false);
      return undefined;
    }
    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(() => {
      walletApi
        .searchRecipients(q)
        .then((rows) => {
          if (!cancelled) setResults(rows);
        })
        .catch(() => {
          if (!cancelled) setResults([]);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, recipient]);

  const free = isMain
    ? Number(main?.balance ?? 0) || 0
    : sourceFree({ from: fromId, currency, balances, main: null, bonus: null });
  const amt = Number(amount) || 0;
  const q = peerQuote(amt, settings, free);
  const canReview = !!recipient && amt > 0 && !q.overBudget && !q.belowMin && !q.aboveMax && settings.enabled;

  const submit = useCallback(async () => {
    if (!recipient || !canReview) return;
    setError(null);
    try {
      await transferToUser({
        fromAccountId: fromId,
        currency,
        amount: String(amt),
        ...(note.trim() ? { note: note.trim() } : {}),
        recipientUserId: recipient.id,
      });
      show({ tone: 'accent', title: `Sent ${amt} ${currency} to ${recipient.name}` });
      setAmount('');
      setNote('');
      setRecipient(null);
      setQuery('');
      setConfirm(false);
    } catch (e) {
      setConfirm(false);
      setError((e as { message?: string }).message ?? 'The transfer did not go through.');
    }
  }, [amt, canReview, currency, fromId, note, recipient, show, transferToUser]);

  if (!settings.enabled) {
    return (
      <FCard>
        <AppText variant="label" weight="700">
          Peer transfers are currently disabled
        </AppText>
        <AppText variant="caption" tone="secondary">
          User-to-user transfers have been turned off by the platform administrator. Try again later.
        </AppText>
      </FCard>
    );
  }

  const limits = [
    settings.min > 0 ? `Min ${moneyIn(settings.min, currency)}` : null,
    settings.max > 0 ? `Max ${moneyIn(settings.max, currency)}` : null,
    settings.feePercent > 0 ? `Fee ${settings.feePercent}%` : null,
  ].filter(Boolean).join(' · ');

  return (
    <FCard>
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <SelectField
        label="From account"
        value={fromId}
        options={fromOptions}
        onChange={(v) => {
          touched.current = true;
          setFromId(v);
          if (v === MAIN_WALLET_ID) setCurrency('USD');
          else setCurrency(live.find((a) => a.id === v)?.baseCurrency ?? currency);
        }}
      />
      <AppText variant="caption" tone="tertiary">
        {isMain ? 'Balance' : 'Free'}:{' '}
        <AppText variant="caption" tone="up" weight="700" numeric>
          {moneyIn(free, isMain ? 'USD' : currency)}
        </AppText>
      </AppText>
      <SelectField
        label="Currency"
        value={currency}
        options={(isMain ? ['USD'] : [...TRANSFER_CURRENCIES]).map((c) => ({ value: c, label: c }))}
        onChange={setCurrency}
        disabled={isMain}
      />

      <View style={styles.field}>
        <AppText variant="micro" tone="tertiary" weight="700" uppercase>
          Recipient
        </AppText>
        {recipient ? (
          <View style={[styles.picked, { borderColor: colors.accent, backgroundColor: colors.accentSoft }]}>
            <RecipientAvatar user={recipient} />
            <View style={styles.flex}>
              <AppText variant="label" weight="700" numberOfLines={1}>
                {recipient.name}
              </AppText>
              <AppText variant="caption" tone="tertiary" numberOfLines={1} numeric>
                {recipient.userUid ?? recipient.email ?? ''}
              </AppText>
            </View>
            <Button
              label="Change"
              size="sm"
              variant="ghost"
              onPress={() => {
                setRecipient(null);
                setQuery('');
                setResults([]);
              }}
            />
          </View>
        ) : (
          <>
            <FInput
              value={query}
              onChange={setQuery}
              placeholder="Enter recipient's User ID (e.g. USR100245)"
              autoCapitalize="characters"
              mono
            />
            {searching || results.length > 0 || query.trim().length >= 2 ? (
              <View style={[styles.results, { borderColor: colors.border, backgroundColor: colors.surface }]}>
                {searching && results.length === 0 ? (
                  <View style={styles.resultRow}>
                    <ActivityIndicator size="small" color={colors.accent} />
                    <AppText variant="caption" tone="tertiary">
                      Searching…
                    </AppText>
                  </View>
                ) : results.length === 0 ? (
                  <AppText variant="caption" tone="tertiary" style={styles.resultPad}>
                    No users found.
                  </AppText>
                ) : (
                  results.map((u) => (
                    <Pressable
                      key={u.id}
                      onPress={() => {
                        setRecipient(u);
                        setResults([]);
                      }}
                      style={({ pressed }) => [styles.resultRow, { backgroundColor: pressed ? colors.surfaceSunken : 'transparent' }]}
                    >
                      <RecipientAvatar user={u} />
                      <View style={styles.flex}>
                        <AppText variant="label" weight="700" numberOfLines={1}>
                          {u.name}
                        </AppText>
                        <AppText variant="caption" tone="tertiary" numberOfLines={1} numeric>
                          {u.userUid ?? u.email ?? ''}
                        </AppText>
                      </View>
                    </Pressable>
                  ))
                )}
              </View>
            ) : null}
          </>
        )}
      </View>

      <AmountField
        value={amount}
        onChange={setAmount}
        currency={currency}
        error={
          q.overBudget
            ? `Exceeds free balance (${moneyIn(free, currency)})`
            : q.belowMin
              ? 'Below minimum transfer amount'
              : q.aboveMax
                ? 'Above maximum transfer amount'
                : null
        }
        hint={limits || undefined}
      />
      <FInput label="Note (optional)" value={note} onChange={setNote} maxLength={120} placeholder="Visible to recipient" autoCapitalize="sentences" />

      {q.fee > 0 && amt > 0 ? (
        <View style={[styles.fee, { backgroundColor: colors.surfaceAlt }]}>
          <KV label="You send" value={moneyIn(amt, currency)} mono />
          <KV label={`Fee ${settings.feePercent}%`} value={moneyIn(q.fee, currency)} tone="warning" mono />
          <KV label="Total debit" value={moneyIn(q.total, currency)} mono strong />
        </View>
      ) : null}

      <Button label="Review Transfer →" onPress={() => setConfirm(true)} disabled={!canReview} size="lg" />

      {confirm && recipient ? (
        <Sheet
          visible
          onClose={() => setConfirm(false)}
          title="Confirm Transfer"
          footer={
            <View style={styles.row2}>
              <Button label="Cancel" variant="secondary" onPress={() => setConfirm(false)} style={styles.flex} />
              <Button label={busy ? 'Sending…' : 'Confirm & Send'} onPress={() => void submit()} loading={busy} style={styles.flex} />
            </View>
          }
        >
          <View style={[styles.picked, { borderColor: colors.border, backgroundColor: colors.surfaceAlt }]}>
            <RecipientAvatar user={recipient} />
            <View style={styles.flex}>
              <AppText variant="label" weight="700" numberOfLines={1}>
                {recipient.name}
              </AppText>
              <AppText variant="caption" tone="tertiary" numeric>
                {recipient.userUid ?? recipient.email ?? ''}
              </AppText>
            </View>
          </View>
          <View style={styles.sheetRows}>
            <KV label="Amount" value={moneyIn(amt, currency)} mono />
            {q.fee > 0 ? <KV label={`Fee (${settings.feePercent}%)`} value={moneyIn(q.fee, currency)} tone="warning" mono /> : null}
            <KV label="You pay" value={moneyIn(q.total, currency)} mono strong />
          </View>
          {note.trim() ? (
            <AppText variant="caption" tone="tertiary">
              Note: “{note.trim()}”
            </AppText>
          ) : null}
        </Sheet>
      ) : null}
    </FCard>
  );
});

const RecipientAvatar = ({ user }: { user: Recipient }): React.JSX.Element =>
  user.avatarUrl ? (
    <Image source={{ uri: user.avatarUrl }} style={styles.avatar} />
  ) : (
    <Initials
      text={user.name.split(/\s+/).filter(Boolean).slice(0, 2).map((s) => s.charAt(0)).join('') || '?'}
      size={40}
      tint={TINT.blue}
      round
    />
  );

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  stack: { gap: spacing.lg },
  field: { gap: spacing.xs },
  row2: { flexDirection: 'row', gap: spacing.md },
  quick: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: spacing.lg,
  },
  picked: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, borderWidth: 1.5, borderRadius: 12, padding: spacing.md },
  results: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, overflow: 'hidden' },
  resultRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md },
  resultPad: { padding: spacing.md },
  fee: { borderRadius: 10, padding: spacing.lg, gap: spacing.xs },
  sheetRows: { gap: spacing.sm, marginTop: spacing.lg },
  avatar: { width: 40, height: 40, borderRadius: 20 },
});
