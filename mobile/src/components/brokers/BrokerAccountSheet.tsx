import React, { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Button } from '@/components/common/Button';
import { ValueRow } from '@/components/common/Screen';
import { Sheet } from '@/components/common/Sheet';
import { AppText } from '@/components/common/Text';
import { spacing } from '@/constants/theme';
import {
  selectBrokerByCode,
  selectFundsFor,
  selectIsBrokerPending,
  useBrokerStore,
} from '@/store/brokerStore';
import { useToastStore } from '@/store/toastStore';
import type { BrokerConnection } from '@/types/broker';
import {
  accountAmount,
  accountBroker,
  accountLine,
  accountStatus,
  accountTitle,
} from '@/utils/brokerAccount';
import { canTakeOrders } from '@/utils/brokerRouting';
import { EMPTY } from '@/utils/format';

interface Props {
  /** The account to show, or null for closed. */
  connection: BrokerConnection | null;
  onClose: () => void;
  onReconnect: (broker: string) => void;
}

/**
 * One linked broker account, and what can be done with it.
 *
 * Opened from the (i) on an account card and from the ⋮ in the header,
 * which is where MetaTrader keeps the same things. Disconnecting asks
 * first, inside the sheet: it wipes the stored login, and a trader who
 * tapped it by mistake would have to find and type their credentials again.
 */
export const BrokerAccountSheet = memo(function BrokerAccountSheet({
  connection,
  onClose,
  onReconnect,
}: Props) {
  // Kept after close, so the sheet slides away with its content still on it
  // rather than emptying first.
  const [shown, setShown] = useState<BrokerConnection | null>(connection);
  const [confirming, setConfirming] = useState(false);

  // The row object is replaced on every refetch; only a DIFFERENT account (or
  // closing) abandons a half-finished disconnect confirmation.
  const connectionId = connection?.id ?? null;
  useEffect(() => {
    if (connection) setShown(connection);
  }, [connection]);
  useEffect(() => {
    setConfirming(false);
  }, [connectionId]);

  const code = shown?.broker ?? '';
  const brokerSelector = useMemo(() => selectBrokerByCode(code), [code]);
  const fundsSelector = useMemo(() => selectFundsFor(code), [code]);
  const pendingSelector = useMemo(() => selectIsBrokerPending(code), [code]);
  const broker = useBrokerStore(brokerSelector);
  const funds = useBrokerStore(fundsSelector);
  const pending = useBrokerStore(pendingSelector);

  const setDefault = useBrokerStore((s) => s.setDefault);
  const verify = useBrokerStore((s) => s.verify);
  const disconnect = useBrokerStore((s) => s.disconnect);
  const loadFunds = useBrokerStore((s) => s.loadFunds);
  const showToast = useToastStore((s) => s.show);

  const name = broker?.name ?? code;
  const live = shown ? canTakeOrders(shown, Date.now()) : false;

  const makeActive = useCallback(async () => {
    await setDefault(code);
    onClose();
  }, [code, setDefault, onClose]);

  const runVerify = useCallback(async () => {
    const result = await verify(code);
    // null means the request itself failed — the store recorded it and the
    // Accounts screen shows it as a banner, so nothing is said twice here.
    if (!result) return;
    showToast(
      result.valid
        ? { tone: 'accent', title: `${name} login is valid` }
        : {
            tone: 'down',
            title: `${name} refused this login`,
            ...(result.reason ? { message: result.reason } : {}),
          },
    );
    if (result.valid) void loadFunds(code);
  }, [code, name, verify, loadFunds, showToast]);

  const runDisconnect = useCallback(async () => {
    await disconnect(code);
    onClose();
  }, [code, disconnect, onClose]);

  if (!shown) return null;

  return (
    <Sheet
      visible={connection !== null}
      onClose={onClose}
      title={accountTitle(shown, broker)}
      subtitle={accountBroker(shown, broker)}
    >
      {confirming ? (
        <View style={styles.block}>
          <AppText variant="body">
            Disconnect {name}? The stored login is wiped from this platform, and orders cannot be
            sent to this account from here until you connect it again. Nothing at {name} itself
            is closed or cancelled.
          </AppText>
          <View style={styles.row}>
            <Button
              label="Cancel"
              variant="secondary"
              onPress={() => setConfirming(false)}
              style={styles.flex}
            />
            <Button
              label="Disconnect"
              variant="danger"
              loading={pending}
              onPress={() => void runDisconnect()}
              style={styles.flex}
            />
          </View>
        </View>
      ) : (
        <View style={styles.block}>
          <View>
            <ValueRow
              label="Status"
              value={accountStatus(shown)}
              valueTone={live ? 'default' : 'down'}
              dense
            />
            <ValueRow label="Login" value={accountLine(shown, broker)} dense />
            <ValueRow
              label="Balance"
              value={funds ? `${accountAmount(funds.totalBalance)} ${funds.currency}` : EMPTY}
              dense
            />
            <ValueRow
              label="Available"
              value={funds ? `${accountAmount(funds.availableCash)} ${funds.currency}` : EMPTY}
              dense
            />
            {broker && broker.markets.length > 0 ? (
              <ValueRow label="Markets" value={broker.markets.join(' · ')} dense />
            ) : null}
          </View>

          {funds && !funds.tradeAllowed ? (
            <AppText variant="caption" tone="warning">
              Read only: {name} reports that this login may not trade. Orders sent to it will be
              refused by the broker.
            </AppText>
          ) : null}

          {!live && shown.lastError?.message ? (
            <AppText variant="caption" tone="down">
              {name} said: {shown.lastError.message}
            </AppText>
          ) : null}

          <View style={styles.actions}>
            {live && !shown.isDefault ? (
              <Button
                label="Make active"
                onPress={() => void makeActive()}
                loading={pending}
                fullWidth
              />
            ) : null}
            {live ? (
              <Button
                label="Verify login"
                variant="secondary"
                onPress={() => void runVerify()}
                loading={pending}
                fullWidth
              />
            ) : null}
            {live ? (
              <Button
                label="Refresh balance"
                variant="secondary"
                onPress={() => void loadFunds(code)}
                disabled={pending}
                fullWidth
              />
            ) : null}
            <Button
              label={live ? 'Update login' : 'Reconnect'}
              variant={live ? 'secondary' : 'primary'}
              onPress={() => {
                onClose();
                onReconnect(code);
              }}
              disabled={pending}
              fullWidth
            />
            <Button
              label="Disconnect"
              variant="ghost"
              onPress={() => setConfirming(true)}
              disabled={pending}
              fullWidth
            />
          </View>
        </View>
      )}
    </Sheet>
  );
});

const styles = StyleSheet.create({
  block: { gap: spacing.lg },
  row: { flexDirection: 'row', gap: spacing.md },
  flex: { flex: 1 },
  actions: { gap: spacing.md },
});
