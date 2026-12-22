import React, { memo, useCallback, useEffect, useState } from 'react';
import { StyleSheet, Switch, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';

import { Button } from '@/components/common/Button';
import { AppText } from '@/components/common/Text';
import { MainWalletGlyph } from '@/components/funds/FundsIcons';
import { CardHeader, FCard, IconBadge, LinkText, Notice, TINT, Tag, ViewTitle } from '@/components/funds/FundsUI';
import { MainDepositPanel, UserWalletWithdrawPanel } from '@/components/funds/UserWalletPanels';
import { spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import { useToastStore } from '@/store/toastStore';
import { useWalletStore } from '@/store/walletStore';
import { toNumber } from '@/utils/decimal';
import {
  fmtDT,
  isMainCredit,
  moneyIn,
  planCountdown,
  planPeriodLabel,
  statusTone,
  subscriptionStatus,
} from '@/utils/funds';

import type { FundsNav } from './nav';

/**
 * Main Wallet — the web's SubscriptionWallet page. The general balance plans
 * renew from, kept apart from the trading accounts: topping it up cannot move
 * a trading balance, and a plan charge never touches one.
 */
export const MainWalletView = memo(function MainWalletView({ nav }: { nav: FundsNav }) {
  const { colors } = useTheme();
  const main = useWalletStore((s) => s.main);
  const history = useWalletStore(useShallow((s) => s.mainHistory));
  const sub = useWalletStore((s) => s.subscription);
  const loadMain = useWalletStore((s) => s.loadMain);
  const setAutoRenew = useWalletStore((s) => s.setAutoRenew);
  const busy = useWalletStore((s) => s.submitting);
  const show = useToastStore((s) => s.show);

  const [panel, setPanel] = useState<'deposit' | 'withdraw' | null>(null);

  useEffect(() => {
    void loadMain();
  }, [loadMain]);

  const ccy = main?.currency ?? 'USD';
  const balance = toNumber(main?.balance);
  const low = !!main && (main.isLowBalance || balance <= toNumber(main.lowBalanceThreshold));
  const status = subscriptionStatus(sub);
  const countdown = planCountdown(sub);

  const toggleAutoRenew = useCallback(
    async (next: boolean) => {
      try {
        await setAutoRenew(next);
        show({ tone: 'accent', title: `Auto-renew ${next ? 'enabled' : 'disabled'}` });
      } catch (e) {
        show({ tone: 'down', title: 'Not changed', message: (e as { message?: string }).message });
      }
    },
    [setAutoRenew, show],
  );

  return (
    <View style={styles.stack}>
      <ViewTitle title="Main Wallet" subtitle="Your general balance. Add funds and move money between your wallets and trading accounts." />

      <FCard>
        <View style={styles.inline}>
          <View style={[styles.dot, { backgroundColor: colors.accent }]} />
          <AppText variant="micro" tone="tertiary" weight="700" uppercase>
            Main wallet
          </AppText>
        </View>
        <View style={styles.balanceRow}>
          <AppText style={styles.balance} weight="700" numeric adjustsFontSizeToFit numberOfLines={1}>
            {moneyIn(balance, ccy)}
          </AppText>
          <AppText variant="label" tone="tertiary">
            {ccy}
          </AppText>
        </View>
        <AppText variant="caption" tone="tertiary">
          Last updated {main?.updatedAt ? fmtDT(main.updatedAt) : '—'}
        </AppText>
        <View style={styles.row2}>
          <Button label="+ Add Funds" onPress={() => setPanel('deposit')} style={styles.flex} />
          <Button label="Withdraw" variant="secondary" onPress={() => setPanel('withdraw')} style={styles.flex} />
        </View>
      </FCard>

      {panel === 'deposit' ? <MainDepositPanel currency={ccy} onClose={() => setPanel(null)} /> : null}
      {panel === 'withdraw' ? (
        <UserWalletWithdrawPanel
          wallet="main"
          currency={ccy}
          balance={balance}
          onClose={() => setPanel(null)}
          onManage={() => nav.go('withdrawal-methods')}
        />
      ) : null}

      <View style={styles.sectionHead}>
        <AppText variant="heading" weight="700" style={styles.flex}>
          Subscription
        </AppText>
        <LinkText label="Manage plans →" onPress={nav.openPlans} />
      </View>
      <FCard>
        <View style={styles.tileHead}>
          <AppText variant="micro" tone="tertiary" weight="700" uppercase style={styles.flex}>
            Current plan
          </AppText>
          <Tag label={status.label} tone={status.tone} />
        </View>
        <AppText variant="heading" weight="700">
          {sub?.planName ?? '—'}
        </AppText>
        {sub?.billingCycle ? (
          <AppText variant="caption" tone="tertiary">
            {sub.billingCycle.toLowerCase()} billing
          </AppText>
        ) : null}
      </FCard>
      <FCard>
        <AppText variant="micro" tone="tertiary" weight="700" uppercase>
          Renews in
        </AppText>
        <AppText variant="heading" weight="700" tone={countdown?.expired ? 'down' : 'default'}>
          {countdown ? countdown.label : '—'}
        </AppText>
        <AppText variant="caption" tone="tertiary">
          {planPeriodLabel(sub)}
        </AppText>
      </FCard>
      <FCard>
        <AppText variant="micro" tone="tertiary" weight="700" uppercase>
          Auto-renew
        </AppText>
        <View style={styles.tileHead}>
          <AppText variant="heading" weight="700" tone={main?.autoRenew ? 'up' : 'secondary'} style={styles.flex}>
            {main?.autoRenew ? 'Enabled' : 'Disabled'}
          </AppText>
          <Switch
            value={!!main?.autoRenew}
            onValueChange={(v) => void toggleAutoRenew(v)}
            disabled={busy || !main}
            trackColor={{ false: colors.borderStrong, true: colors.up }}
            thumbColor={colors.surface}
          />
        </View>
        <AppText variant="caption" tone="tertiary">
          Plan renewals are deducted from this Main Wallet. {main?.gracePeriodDays ?? 0}-day grace period.
        </AppText>
      </FCard>
      {low ? <Notice tone="warning">⚠ Low balance — ensure sufficient funds in your Main Wallet before your renewal date.</Notice> : null}

      <FCard>
        <CardHeader title="Transaction history" />
        <View style={styles.inlineBetween}>
          <AppText variant="caption" tone="tertiary">
            Every credit and debit on this wallet.
          </AppText>
          <AppText variant="caption" tone="tertiary">
            {history.length} entr{history.length === 1 ? 'y' : 'ies'}
          </AppText>
        </View>
        {history.length === 0 ? (
          <AppText variant="caption" tone="tertiary" style={styles.center}>
            No transactions yet
          </AppText>
        ) : (
          history.map((t) => {
            const credit = isMainCredit(t);
            return (
              <View key={t.id} style={[styles.txn, { borderTopColor: colors.border }]}>
                <View style={styles.flex}>
                  <View style={styles.inline}>
                    <View style={[styles.dot, { backgroundColor: credit ? colors.up : colors.down }]} />
                    <AppText variant="label" weight="700" numberOfLines={1} style={styles.shrink}>
                      {t.reason.replace(/_/g, ' ')}
                    </AppText>
                  </View>
                  {t.note ? (
                    <AppText variant="caption" tone="tertiary" numberOfLines={2}>
                      {t.note}
                    </AppText>
                  ) : null}
                  <AppText variant="caption" tone="tertiary" numeric>
                    {fmtDT(t.createdAt)}
                    {t.planCode ? ` · ${t.planCode}${t.billingCycle ? ` · ${t.billingCycle}` : ''}` : ''}
                  </AppText>
                </View>
                <View style={styles.right}>
                  <AppText variant="label" weight="700" tone={credit ? 'up' : 'down'} numeric>
                    {credit ? '+' : '−'}
                    {moneyIn(t.amount, ccy)}
                  </AppText>
                  <AppText variant="caption" tone="tertiary" numeric>
                    {t.balanceAfter !== null ? moneyIn(t.balanceAfter, ccy) : '—'}
                  </AppText>
                  <Tag label={t.status} tone={statusTone(t.status)} />
                </View>
              </View>
            );
          })
        )}
      </FCard>
    </View>
  );
});

/** The Main Wallet's card on other views — the web's Account Details entry point. */
export const MainWalletLink = memo(function MainWalletLink({ onOpen }: { onOpen: () => void }) {
  return (
    <FCard>
      <View style={styles.inline}>
        <IconBadge tint={TINT.blue} size={44}>
          <MainWalletGlyph color={TINT.blue} size={22} />
        </IconBadge>
        <View style={styles.flex}>
          <AppText variant="label" weight="700">
            Main Wallet
          </AppText>
          <AppText variant="caption" tone="tertiary">
            Separate balance for plan purchases & renewals — trading funds are never touched.
          </AppText>
        </View>
        <LinkText label="Open →" onPress={onOpen} />
      </View>
    </FCard>
  );
});

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  shrink: { flexShrink: 1 },
  stack: { gap: spacing.lg },
  center: { textAlign: 'center' },
  inline: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  inlineBetween: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md },
  dot: { width: 6, height: 6, borderRadius: 3 },
  balanceRow: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm },
  balance: { fontSize: 34, letterSpacing: -0.5, flexShrink: 1 },
  row2: { flexDirection: 'row', gap: spacing.md },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, marginTop: spacing.sm },
  tileHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  txn: { flexDirection: 'row', gap: spacing.md, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: spacing.md },
  right: { alignItems: 'flex-end', gap: 2 },
});
