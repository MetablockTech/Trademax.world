import React, { memo, useCallback, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Pressable, StyleSheet, View } from 'react-native';

import { Sheet } from '@/components/common/Sheet';
import { AppText } from '@/components/common/Text';
import { useTheme } from '@/hooks/useTheme';
import { accountLabel, selectPlans, useAccountStore } from '@/store/accountStore';
import type { TradingAccount } from '@/types/trading';

/**
 * Which account the screen is showing, and a way to change it.
 *
 * The store has carried `accounts` and `select()` since the beginning, but
 * nothing on a trading screen ever exposed them — the app silently used
 * `accounts[0]` and a trader with several accounts had no way to reach the
 * others. This is that control.
 *
 * It names the account in the header rather than hiding the choice behind a
 * menu, because "whose positions am I looking at" is the first question a
 * trader asks of a position list, and a wrong answer is expensive.
 */
// Naming lives in the store, beside the tier catalogue it reads — see
// accountLabel. This showed `a.accountType`, a raw code like "STANDARD".

const detail = (a: TradingAccount | null): string =>
  a ? `${a.accountNumber} · ${a.baseCurrency}` : 'Nothing to trade on yet';

export const AccountSwitcher = memo(function AccountSwitcher() {
  const { colors } = useTheme();
  const accounts = useAccountStore((s) => s.accounts);
  const selectedId = useAccountStore((s) => s.selectedId);
  const select = useAccountStore((s) => s.select);
  const plans = useAccountStore(useShallow(selectPlans));
  const label = useCallback(
    (a: TradingAccount | null) => accountLabel(a, plans),
    [plans],
  );

  const [open, setOpen] = useState(false);
  const selected = accounts.find((a) => a.id === selectedId) ?? null;

  const choose = useCallback(
    (id: string) => {
      select(id);
      setOpen(false);
    },
    [select],
  );

  // One account is not a choice. Showing a dropdown that cannot go anywhere
  // invites a tap that does nothing, so it stays a plain label.
  const switchable = accounts.length > 1;

  return (
    <>
      <Pressable
        onPress={switchable ? () => setOpen(true) : undefined}
        disabled={!switchable}
        accessibilityRole={switchable ? 'button' : 'text'}
        accessibilityLabel={
          switchable ? `Account ${label(selected)}. Tap to switch.` : `Account ${label(selected)}`
        }
        style={({ pressed }) => [
          styles.trigger,
          { borderColor: colors.border },
          pressed && switchable ? { opacity: 0.6 } : null,
        ]}
      >
        <View style={styles.triggerText}>
          <AppText variant="body" numberOfLines={1}>
            {label(selected)}
          </AppText>
          <AppText variant="caption" tone="secondary" numberOfLines={1}>
            {detail(selected)}
          </AppText>
        </View>
        {switchable ? (
          <AppText variant="caption" tone="secondary">
            ▾
          </AppText>
        ) : null}
      </Pressable>

      <Sheet visible={open} onClose={() => setOpen(false)} title="Switch account">
        {accounts.map((account) => {
          const isCurrent = account.id === selectedId;
          return (
            <Pressable
              key={account.id}
              onPress={() => choose(account.id)}
              accessibilityRole="button"
              accessibilityState={{ selected: isCurrent }}
              style={({ pressed }) => [
                styles.row,
                { borderBottomColor: colors.border },
                pressed ? { opacity: 0.6 } : null,
              ]}
            >
              <View style={styles.rowText}>
                <AppText variant="body">{label(account)}</AppText>
                <AppText variant="caption" tone="secondary">
                  {account.accountNumber} · {account.baseCurrency} · 1:{account.leverage}
                </AppText>
              </View>
              {/* A disabled account is still worth listing — a trader looking
                  for it should find it, and learn why it cannot be used. */}
              {!account.isTradingEnabled ? (
                <AppText variant="caption" tone="secondary">
                  TRADING OFF
                </AppText>
              ) : isCurrent ? (
                <AppText variant="caption">✓</AppText>
              ) : null}
            </Pressable>
          );
        })}
      </Sheet>
    </>
  );
});

const styles = StyleSheet.create({
  trigger: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
    maxWidth: 220,
  },
  triggerText: { flexShrink: 1 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowText: { flexShrink: 1 },
});
