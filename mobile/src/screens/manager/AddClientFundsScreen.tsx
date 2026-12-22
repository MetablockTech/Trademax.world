import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useRef, useState } from 'react';
import { ScrollView, StyleSheet } from 'react-native';

import { hierarchyApi } from '@/api/hierarchy.api';
import { Button, IconButton } from '@/components/common/Button';
import { TextField } from '@/components/common/Controls';
import { Banner } from '@/components/common/Feedback';
import { KeyboardAvoider } from '@/components/common/KeyboardAvoider';
import { BackIcon } from '@/components/common/MenuIcons';
import { Card, Header, Screen, ValueRow } from '@/components/common/Screen';
import { AppText } from '@/components/common/Text';
import { spacing } from '@/constants/theme';
import type { ManagerStackParamList } from '@/navigation/types';
import { useToastStore } from '@/store/toastStore';
import type { FundsAdded } from '@/types/manager';
import { isNormalisedError, normaliseError } from '@/utils/errors';
import { addFundsAmountError, sanitizeAmount } from '@/utils/managerClients';

type Props = NativeStackScreenProps<ManagerStackParamList, 'AddClientFunds'>;

const money = (n: number, currency: string): string =>
  `${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;

/**
 * Add funds — the welcome message's "Not enough money? Contact your Manager
 * to add funds.", on the phone. The amount goes to the client's live trading
 * account (POST /hierarchy/clients/:id/add-funds); the server keeps it in the
 * wallet ledger and the audit log, and refuses a client outside this
 * manager's book or an amount over their per-credit limit.
 *
 * Shown only to a manager with the DEPOSITS module (Add Funds) switched on;
 * if it was switched off meanwhile the server says so and the screen explains.
 */
export const AddClientFundsScreen = ({ navigation, route }: Props): React.JSX.Element => {
  const { userId, name, loginId } = route.params;
  const showToast = useToastStore((s) => s.show);

  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [amountError, setAmountError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<FundsAdded | null>(null);
  const inFlight = useRef(false);

  const submit = useCallback(async (): Promise<void> => {
    if (inFlight.current) return;
    const invalid = addFundsAmountError(amount);
    setAmountError(invalid);
    setFailure(null);
    if (invalid) return;

    inFlight.current = true;
    setSaving(true);
    try {
      const added = await hierarchyApi.addFunds(userId, Number(amount), note);
      setResult(added);
      showToast({ tone: 'accent', title: 'Funds added', message: money(added.amount, added.currency) });
    } catch (e) {
      const err = isNormalisedError(e) ? e : normaliseError(e, 'hierarchy.addFunds');
      if (err.code === 'PERMISSION_DENIED') {
        setFailure('Adding funds is switched off for your account. Ask your admin to enable Add Funds for you.');
      } else if (err.code === 'MANAGER_DISABLED') {
        setFailure('Manager access has been disabled. Contact your administrator.');
      } else if (err.code === 'OVER_DEPOSIT_LIMIT' || err.code === 'VALIDATION_ERROR') {
        setAmountError(err.message);
      } else if (err.kind === 'timeout' || err.kind === 'network') {
        // Not retried on its own: the credit may have landed.
        setFailure(`${err.message} The funds may have been added — check with your admin before trying again.`);
      } else {
        // FORBIDDEN (no longer your client), NO_ACCOUNT, …
        setFailure(err.message);
      }
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }, [amount, note, showToast, userId]);

  const back = (
    <IconButton onPress={navigation.goBack} accessibilityLabel="Back" disabled={saving}>
      <BackIcon />
    </IconButton>
  );

  if (result) {
    return (
      <Screen sunken edges={['top']}>
        <Header title="Funds added" subtitle={result.name || name || loginId || undefined} left={back} />
        <ScrollView contentContainerStyle={styles.content}>
          <Card style={styles.card}>
            <ValueRow label="Added" value={money(result.amount, result.currency)} dense />
            <ValueRow
              label="New balance"
              value={result.balance !== null ? money(result.balance, result.currency) : '—'}
              dense
            />
            <ValueRow label="Account" value={result.accountNumber ?? '—'} dense />
            <ValueRow label="Login ID" value={result.loginId ?? loginId ?? '—'} dense />
          </Card>
          <Button label="Done" onPress={navigation.goBack} style={styles.submit} />
        </ScrollView>
      </Screen>
    );
  }

  return (
    <Screen sunken edges={['top']}>
      <Header title="Add funds" subtitle={name || loginId || undefined} left={back} />
      <KeyboardAvoider>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          {failure ? <Banner tone="danger" message={failure} /> : null}

          <Card style={styles.card}>
            <ValueRow label="Client" value={name || '—'} dense />
            <ValueRow label="Login ID" value={loginId ?? '—'} dense />
          </Card>

          <Card style={styles.card}>
            <TextField
              label="Amount (account currency)"
              value={amount}
              onChange={(v) => {
                setAmount(sanitizeAmount(v));
                setAmountError(null);
              }}
              placeholder="0.00"
              keyboardType="decimal-pad"
              error={amountError}
              autoFocus
            />
            <TextField
              label="Note (optional)"
              value={note}
              onChange={(v) => setNote(v.slice(0, 120))}
              placeholder="e.g. cash received"
              autoCapitalize="sentences"
            />
            <AppText variant="caption" tone="tertiary">
              Credited to the client&apos;s live trading account at once and shown in their transaction history.
            </AppText>
          </Card>

          <Button label="Add funds" onPress={() => void submit()} loading={saving} disabled={saving} style={styles.submit} />
        </ScrollView>
      </KeyboardAvoider>
    </Screen>
  );
};

const styles = StyleSheet.create({
  content: { padding: spacing.md, gap: spacing.sm, paddingBottom: spacing.xxl },
  card: { padding: spacing.md, gap: spacing.sm },
  submit: { marginTop: spacing.sm },
});
