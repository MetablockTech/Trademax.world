import React, { memo, useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';

import { Button } from '@/components/common/Button';
import { AppText } from '@/components/common/Text';
import { BonusGlyph, InOutGlyph, SearchGlyph } from '@/components/funds/FundsIcons';
import {
  CardHeader,
  FCard,
  FInput,
  Grid,
  IconBadge,
  LinkText,
  SelectField,
  TINT,
  Tag,
  Tile,
  ViewTitle,
} from '@/components/funds/FundsUI';
import { UserWalletWithdrawPanel } from '@/components/funds/UserWalletPanels';
import { spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import { useWalletStore } from '@/store/walletStore';
import { toNumber } from '@/utils/decimal';
import {
  BONUS_STATUSES,
  EMPTY_BONUS_FILTER,
  bonusTypeOptions,
  filterBonusTxns,
  fmtDT,
  hasBonusFilter,
  moneyIn,
  reasonLabel,
  type BonusFilter,
} from '@/utils/funds';

import type { FundsNav } from './nav';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Bonus Wallet — the web's BonusWallet page. Every bonus credit lands here
 * automatically. It is withdrawn from and transferred out
 * of, never deposited into — so there is a Withdraw and no Add Funds.
 */
export const BonusWalletView = memo(function BonusWalletView({ nav }: { nav: FundsNav }) {
  const { colors } = useTheme();
  const bonus = useWalletStore((s) => s.bonus);
  const txns = useWalletStore(useShallow((s) => s.bonusHistory));
  const loadBonus = useWalletStore((s) => s.loadBonus);

  const [withdrawing, setWithdrawing] = useState(false);
  const [filter, setFilter] = useState<BonusFilter>(EMPTY_BONUS_FILTER);
  const set = <K extends keyof BonusFilter>(key: K) => (value: BonusFilter[K]): void =>
    setFilter((f) => ({ ...f, [key]: value }));

  useEffect(() => {
    void loadBonus();
  }, [loadBonus]);

  const ccy = bonus?.currency ?? 'USD';
  const balance = toNumber(bonus?.balance);
  // A half-typed date is not a filter yet.
  const effective = useMemo(
    () => ({ ...filter, from: DATE.test(filter.from) ? filter.from : '', to: DATE.test(filter.to) ? filter.to : '' }),
    [filter],
  );
  const filtered = useMemo(() => filterBonusTxns(txns, effective), [effective, txns]);
  const typeOptions = useMemo(() => bonusTypeOptions(txns), [txns]);
  const filtering = hasBonusFilter(effective);
  const shown = filtering ? filtered.length : txns.length;

  return (
    <View style={styles.stack}>
      <ViewTitle
        title="Bonus Wallet"
        subtitle="Bonus credits are added here automatically. Withdraw them to your bank or crypto wallet anytime."
      />

      <FCard>
        <View style={styles.inline}>
          <View style={[styles.dot, { backgroundColor: colors.up }]} />
          <AppText variant="micro" tone="tertiary" weight="700" uppercase>
            Bonus wallet
          </AppText>
        </View>
        <AppText style={styles.balance} weight="700" numeric adjustsFontSizeToFit numberOfLines={1}>
          {moneyIn(balance, ccy)}
        </AppText>
        <AppText variant="caption" tone="tertiary">
          Lifetime earnings:{' '}
          <AppText variant="caption" tone="secondary" weight="700" numeric>
            {moneyIn(bonus?.totalEarnings ?? 0, ccy)}
          </AppText>
        </AppText>
        <Button label="Withdraw" onPress={() => setWithdrawing(true)} />
        <Grid columns={2}>
          <Tile label="Total Bonus Rewards" value={moneyIn(bonus?.totalBonusRewards ?? 0, ccy)} />
        </Grid>
      </FCard>

      {withdrawing ? (
        <UserWalletWithdrawPanel
          wallet="bonus"
          currency={ccy}
          balance={balance}
          onClose={() => setWithdrawing(false)}
          onManage={() => nav.go('withdrawal-methods')}
        />
      ) : null}

      <FCard>
        <CardHeader title="Transaction History" />
        <AppText variant="caption" tone="tertiary">
          {filtering ? `${filtered.length} of ${txns.length}` : txns.length} record{shown === 1 ? '' : 's'}
        </AppText>

        {txns.length > 0 ? (
          <View style={styles.filters}>
            <FInput
              value={filter.q}
              onChange={set('q')}
              placeholder="Search description or ID..."
              left={<SearchGlyph color={colors.textTertiary} size={14} />}
            />
            <View style={styles.row2}>
              <View style={styles.flex}>
                <SelectField
                  value={filter.type}
                  options={[{ value: '', label: 'All types' }, ...typeOptions.map((r) => ({ value: r, label: reasonLabel(r) }))]}
                  onChange={set('type')}
                  sheetTitle="Type"
                />
              </View>
              <View style={styles.flex}>
                <SelectField
                  value={filter.status}
                  options={[{ value: '', label: 'All statuses' }, ...BONUS_STATUSES.map((s) => ({ value: s, label: s }))]}
                  onChange={set('status')}
                  sheetTitle="Status"
                />
              </View>
            </View>
            <SelectField
              value={filter.dir}
              options={[
                { value: '', label: 'All' },
                { value: 'CREDIT', label: 'Credit (+)' },
                { value: 'DEBIT', label: 'Debit (-)' },
              ]}
              onChange={set('dir')}
              sheetTitle="Direction"
            />
            <View style={styles.row2}>
              <View style={styles.flex}>
                <FInput label="From" value={filter.from} onChange={set('from')} placeholder="YYYY-MM-DD" keyboardType="numbers-and-punctuation" maxLength={10} mono />
              </View>
              <View style={styles.flex}>
                <FInput label="To" value={filter.to} onChange={set('to')} placeholder="YYYY-MM-DD" keyboardType="numbers-and-punctuation" maxLength={10} mono />
              </View>
            </View>
            {hasBonusFilter(filter) ? <LinkText label="Clear filters" tone="secondary" onPress={() => setFilter(EMPTY_BONUS_FILTER)} /> : null}
          </View>
        ) : null}

        {txns.length === 0 ? (
          <View style={styles.empty}>
            <IconBadge tint={TINT.green} size={44}>
              <BonusGlyph color={TINT.green} size={20} />
            </IconBadge>
            <AppText variant="caption" tone="tertiary" style={styles.center}>
              No transactions yet. Bonus credits will appear here automatically.
            </AppText>
          </View>
        ) : filtered.length === 0 ? (
          <View style={styles.empty}>
            <AppText variant="caption" tone="tertiary" style={styles.center}>
              No transactions match your filters.
            </AppText>
            <LinkText label="Clear filters" onPress={() => setFilter(EMPTY_BONUS_FILTER)} />
          </View>
        ) : (
          filtered.map((t) => {
            const credit = t.transactionType === 'CREDIT';
            return (
              <View key={t.id} style={[styles.txn, { borderTopColor: colors.border }]}>
                <IconBadge tint={credit ? TINT.green : TINT.red} size={32}>
                  <InOutGlyph up={credit} color={credit ? TINT.green : TINT.red} size={14} />
                </IconBadge>
                <View style={styles.flex}>
                  <Tag label={reasonLabel(t.reason)} tone={credit ? 'up' : 'down'} />
                  <AppText variant="caption" tone="tertiary" numberOfLines={2}>
                    {t.note ?? '—'}
                  </AppText>
                  <AppText variant="micro" tone="tertiary" numeric>
                    {fmtDT(t.createdAt)} · {t.id.slice(-10)}
                  </AppText>
                </View>
                <View style={styles.right}>
                  <AppText variant="label" weight="700" tone={credit ? 'up' : 'down'} numeric>
                    {credit ? '+' : '-'}
                    {moneyIn(t.amount, ccy)}
                  </AppText>
                  <AppText variant="caption" tone="tertiary" numeric>
                    {moneyIn(t.balanceAfter ?? 0, ccy)}
                  </AppText>
                  <AppText variant="micro" tone="up" weight="700">
                    {t.status || 'SUCCESS'}
                  </AppText>
                </View>
              </View>
            );
          })
        )}
      </FCard>
    </View>
  );
});

/** The Bonus Wallet's card on other views — the web's Account Details entry point. */
export const BonusWalletLink = memo(function BonusWalletLink({ onOpen }: { onOpen: () => void }) {
  return (
    <FCard>
      <View style={styles.inline}>
        <IconBadge tint={TINT.green} size={44}>
          <BonusGlyph color={TINT.green} size={22} />
        </IconBadge>
        <View style={styles.flex}>
          <AppText variant="label" weight="700">
            Bonus Wallet
          </AppText>
          <AppText variant="caption" tone="tertiary">
            Bonus credits, added automatically. Transfer out to spend — or withdraw.
          </AppText>
        </View>
        <LinkText label="Open →" tone="up" onPress={onOpen} />
      </View>
    </FCard>
  );
});

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  stack: { gap: spacing.lg },
  center: { textAlign: 'center' },
  inline: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  dot: { width: 6, height: 6, borderRadius: 3 },
  balance: { fontSize: 34, letterSpacing: -0.5 },
  filters: { gap: spacing.md },
  row2: { flexDirection: 'row', gap: spacing.md },
  empty: { alignItems: 'center', gap: spacing.md, paddingVertical: spacing.lg },
  txn: { flexDirection: 'row', gap: spacing.md, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: spacing.md },
  right: { alignItems: 'flex-end', gap: 2 },
});
