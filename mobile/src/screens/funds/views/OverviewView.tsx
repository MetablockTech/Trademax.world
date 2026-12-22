import { useFocusEffect } from '@react-navigation/native';
import React, { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { AppState, Pressable, StyleSheet, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';

import { overviewApi, type OverviewFigures, type PerfRange, type SeriesBucket } from '@/api/userWallets.api';
import { Button } from '@/components/common/Button';
import { AppText } from '@/components/common/Text';
import { AreaChart } from '@/components/common/AreaChart';
import {
  ChartGlyph,
  ClockGlyph,
  GiftGlyph,
  InOutGlyph,
  LayersGlyph,
  LockGlyph,
  PlusGlyph,
  ShieldGlyph,
  SwapGlyph,
  TargetGlyph,
  TrendGlyph,
  UsersGlyph,
  WalletGlyph,
} from '@/components/funds/FundsIcons';
import { CardHeader, FCard, Grid, IconBadge, LinkText, SelectField, StatusBadge, TINT, Tag, Tile, ViewTitle } from '@/components/funds/FundsUI';
import { spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import { useAccountStore } from '@/store/accountStore';
import { useWalletStore } from '@/store/walletStore';
import { toNumber } from '@/utils/decimal';
import {
  fmtDT,
  fundsTotals,
  money,
  moneyFlows,
  openPositionCounts,
  overviewAccountRows,
  overviewWinRate,
  rateOr,
  recentMoves,
  signedMoney,
  toUsd,
} from '@/utils/funds';

import type { FundsNav } from './nav';

/** P&L on screen moves with the positions; nothing else needs polling. */
const POSITIONS_MS = 10_000;

const RANGES: readonly { value: PerfRange; label: string }[] = [
  { value: '1w', label: 'This Week' },
  { value: '1m', label: 'This Month' },
  { value: '1y', label: 'This Year' },
];

/**
 * Account Overview — the web's AccountOverview, the wallet's landing view: the
 * total across every wallet, the Main and Bonus wallets, the trading
 * summary, the accounts, performance, and the latest money movements.
 */
export const OverviewView = memo(function OverviewView({ nav, refreshKey }: { nav: FundsNav; refreshKey: number }) {
  const { colors } = useTheme();
  const accounts = useAccountStore(useShallow((s) => s.accounts));
  const balances = useWalletStore(useShallow((s) => s.balances));
  const deposits = useWalletStore(useShallow((s) => s.deposits));
  const withdrawals = useWalletStore(useShallow((s) => s.withdrawals));
  const positions = useWalletStore(useShallow((s) => s.positions));
  const main = useWalletStore((s) => s.main);
  const bonus = useWalletStore((s) => s.bonus);
  const fxRate = useWalletStore((s) => s.fxRate);
  const refreshPositions = useWalletStore((s) => s.refreshPositions);

  const [figures, setFigures] = useState<OverviewFigures | null>(null);
  const [range, setRange] = useState<PerfRange>('1m');
  const [series, setSeries] = useState<SeriesBucket[]>([]);

  useEffect(() => {
    let cancelled = false;
    overviewApi.figures().then(
      (f) => {
        if (!cancelled) setFigures(f);
      },
      // Each figure already degrades on its own; this only guards the whole.
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  useEffect(() => {
    let cancelled = false;
    overviewApi.series(range).then(
      (b) => {
        if (!cancelled) setSeries(b);
      },
      () => {
        if (!cancelled) setSeries([]);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [range, refreshKey]);

  useFocusEffect(
    useCallback(() => {
      const timer = setInterval(() => {
        if (AppState.currentState === 'active') void refreshPositions();
      }, POSITIONS_MS);
      return () => clearInterval(timer);
    }, [refreshPositions]),
  );

  const rate = rateOr(fxRate);
  const totals = useMemo(() => fundsTotals(balances, accounts, positions, rate), [accounts, balances, positions, rate]);
  const rows = useMemo(() => overviewAccountRows(accounts, balances, positions, rate), [accounts, balances, positions, rate]);
  const flows = useMemo(() => moneyFlows(deposits, withdrawals, rate), [deposits, rate, withdrawals]);
  const counts = useMemo(() => openPositionCounts(positions), [positions]);
  const recent = useMemo(() => recentMoves(deposits, withdrawals), [deposits, withdrawals]);

  const mainUsd = toUsd(toNumber(main?.balance), main?.currency, rate);
  const refUsd = toUsd(toNumber(bonus?.balance), bonus?.currency, rate);
  const totalUsd = mainUsd + refUsd + totals.equity;

  const lifetime = bonus ? toUsd(toNumber(bonus.totalEarnings), bonus.currency, rate) : 0;
  const bonusRewards = bonus ? toUsd(toNumber(bonus.totalBonusRewards), bonus.currency, rate) : 0;
  const winRate = overviewWinRate(figures?.winRate ?? null, figures?.closed ?? null);
  const totalTrades = figures?.closed?.totalTrades ?? figures?.totalTradesLive ?? 0;
  const perfNet = series.reduce((s, b) => s + b.netProfit, 0);
  const perfPct = totals.equity > 0 ? (perfNet / totals.equity) * 100 : 0;
  const labelStep = Math.max(1, Math.ceil(series.length / 5));

  return (
    <View style={styles.stack}>
      <ViewTitle title="Account Overview" subtitle="Manage your funds, view balance and wallet history" />
      <View style={styles.row3}>
        <HeaderBtn primary label="Deposit" icon={<PlusGlyph color={colors.onAccent} size={14} />} onPress={() => nav.go('grow')} />
        <HeaderBtn label="Withdraw" icon={<InOutGlyph color={colors.text} size={14} />} onPress={() => nav.go('withdraw')} />
        <HeaderBtn label="Transfer" icon={<SwapGlyph color={colors.text} size={14} />} onPress={() => nav.go('transfer')} />
      </View>

      <FCard>
        <AppText variant="micro" tone="tertiary" weight="700" uppercase>
          Total Wallet Balance
        </AppText>
        <AppText style={styles.big} weight="700" numeric adjustsFontSizeToFit numberOfLines={1}>
          {money(totalUsd)}
        </AppText>
        <AppText variant="caption" tone="tertiary">
          Main Wallet + Bonus Wallet + your trading accounts&apos; equity
        </AppText>
        <BreakRow tint={TINT.indigo} icon={<WalletGlyph color={TINT.indigo} size={16} />} label="Main Wallet" value={money(mainUsd)} />
        <BreakRow tint={TINT.purple} icon={<GiftGlyph color={TINT.purple} size={16} />} label="Bonus Wallet" value={money(refUsd)} />
        <BreakRow tint={TINT.green} icon={<ChartGlyph color={TINT.green} size={16} />} label="Trading Accounts (Equity)" value={money(totals.equity)} />
      </FCard>

      <FCard>
        <View style={styles.between}>
          <Tag label="Deposit & Withdraw" tone="accent" />
          <LinkText label="View Main Wallet History →" onPress={() => nav.go('subscription')} />
        </View>
        <View style={styles.walletHead}>
          <View style={[styles.solid, { backgroundColor: TINT.indigo }]}>
            <WalletGlyph color="#FFFFFF" size={22} />
          </View>
          <View style={styles.flex}>
            <AppText variant="label" weight="700">
              Main Wallet
            </AppText>
            <AppText variant="title" weight="700" numeric>
              {money(mainUsd)}
            </AppText>
            <AppText variant="caption" tone="tertiary">
              Available Balance
            </AppText>
          </View>
        </View>
        <Grid columns={2}>
          <Tile label="Total Deposits" value={money(flows.totalDeposits)} tone="up" />
          <Tile label="Total Withdrawals" value={money(flows.totalWithdrawals)} tone="down" />
        </Grid>
        <View style={styles.row2}>
          <Button label="Deposit" onPress={() => nav.go('subscription')} style={styles.flex} />
          <Button label="Withdraw" variant="secondary" onPress={() => nav.go('subscription')} style={styles.flex} />
        </View>
      </FCard>

      <FCard>
        <View style={styles.between}>
          <Tag label="Withdraw Only" tone="accent" />
          <LinkText label="View Bonus Wallet History →" onPress={() => nav.go('bonus')} />
        </View>
        <View style={styles.walletHead}>
          <View style={[styles.solid, { backgroundColor: TINT.purple }]}>
            <UsersGlyph color="#FFFFFF" size={22} />
          </View>
          <View style={styles.flex}>
            <AppText variant="label" weight="700">
              Bonus Wallet
            </AppText>
            <AppText variant="title" weight="700" numeric>
              {money(refUsd)}
            </AppText>
            <AppText variant="caption" tone="tertiary">
              Available Balance
            </AppText>
          </View>
        </View>
        <Grid columns={2}>
          <Tile label="Lifetime Earnings" value={money(lifetime)} tone="up" />
          <Tile label="Bonus Rewards" value={money(bonusRewards)} />
        </Grid>
        <Pressable onPress={() => nav.go('bonus')} style={[styles.purpleBtn, { backgroundColor: TINT.purple }]} accessibilityRole="button">
          <InOutGlyph color="#FFFFFF" size={14} />
          <AppText variant="label" weight="700" style={styles.white}>
            Withdraw Now
          </AppText>
        </Pressable>
      </FCard>

      <FCard>
        <CardHeader title="Overall Trading Summary" />
        <Grid columns={2}>
          <Tile
            icon={<Badge tint={TINT.indigo}><ChartGlyph color={TINT.indigo} size={14} /></Badge>}
            label="Equity (Total)"
            value={money(totals.equity)}
            foot={Math.abs(perfPct) > 0.005 ? `${perfPct >= 0 ? '↑ +' : '↓ '}${perfPct.toFixed(2)}%` : undefined}
            footTone={perfPct >= 0 ? 'up' : 'down'}
          />
          <Tile icon={<Badge tint={TINT.amber}><ClockGlyph color={TINT.amber} size={14} /></Badge>} label="Pending Withdrawals" value={money(flows.pendingWithdrawals)} />
          <Tile icon={<Badge tint={TINT.sky}><TrendGlyph color={TINT.sky} size={14} /></Badge>} label="Free Margin" value={money(totals.free)} />
          <Tile icon={<Badge tint={TINT.purple}><LockGlyph color={TINT.purple} size={14} /></Badge>} label="Used Margin" value={money(totals.locked)} />
          <Tile
            icon={<Badge tint={TINT.green}><ShieldGlyph color={TINT.green} size={14} /></Badge>}
            label="Margin Level"
            value={totals.marginLevel !== null ? `${totals.marginLevel.toFixed(2)}%` : '—'}
            foot={totals.marginLevel === null ? undefined : totals.marginLevel >= 100 ? '● Safe' : '● At risk'}
            footTone={totals.marginLevel !== null && totals.marginLevel < 100 ? 'down' : 'up'}
          />
          <Tile
            icon={<Badge tint={totals.unrealized >= 0 ? TINT.green : TINT.red}><TrendGlyph color={totals.unrealized >= 0 ? TINT.green : TINT.red} size={14} /></Badge>}
            label="Today's P&L"
            value={signedMoney(totals.unrealized)}
            tone={totals.unrealized >= 0 ? 'up' : 'down'}
          />
        </Grid>
      </FCard>

      <FCard>
        <CardHeader title="Your Trading Accounts" action={{ label: 'View All Accounts →', onPress: () => nav.go('details') }} />
        {rows.length === 0 ? (
          <AppText variant="caption" tone="tertiary" style={styles.center}>
            No trading accounts yet
          </AppText>
        ) : (
          rows.map(({ account, balanceUsd, equity, pnl, pct }) => (
            <View key={account.id} style={[styles.accRow, { borderTopColor: colors.border }]}>
              <View style={[styles.accBadge, { backgroundColor: `${TINT.indigo}22` }]}>
                <AppText variant="caption" weight="700" style={{ color: TINT.indigo }}>
                  {(account.accountNumber || 'AC').slice(-2)}
                </AppText>
              </View>
              <View style={styles.flex}>
                <View style={styles.inline}>
                  <AppText variant="label" weight="700" numberOfLines={1} style={styles.shrink}>
                    {account.accountNumber || account.id.slice(-6)}
                  </AppText>
                  <Tag label="Live" tone="up" />
                </View>
                <AppText variant="caption" tone="tertiary" numberOfLines={1}>
                  {account.nickname || account.accountType}
                </AppText>
                <AppText variant="caption" tone="secondary" numeric>
                  Bal {money(balanceUsd)} · Eq {money(equity)}
                </AppText>
              </View>
              <View style={styles.right}>
                <AppText variant="label" weight="700" tone={pnl >= 0 ? 'up' : 'down'} numeric>
                  {signedMoney(pnl)}
                </AppText>
                <AppText variant="micro" tone={pct >= 0 ? 'up' : 'down'} numeric>
                  {pct >= 0 ? '+' : ''}
                  {pct.toFixed(2)}%
                </AppText>
                <LinkText label="View" onPress={() => nav.go('details')} />
              </View>
            </View>
          ))
        )}
      </FCard>

      <FCard>
        <View style={styles.between}>
          <AppText variant="label" weight="700">
            Performance Overview
          </AppText>
          <View style={styles.rangeSel}>
            <SelectField compact value={range} options={RANGES} onChange={setRange} sheetTitle="Performance range" />
          </View>
        </View>
        <View>
          <AppText variant="caption" tone="tertiary">
            Total Profit/Loss
          </AppText>
          <View style={styles.inline}>
            <AppText variant="title" weight="700" tone={perfNet >= 0 ? 'up' : 'down'} numeric>
              {signedMoney(perfNet)}
            </AppText>
            <AppText variant="caption" weight="700" tone={perfPct >= 0 ? 'up' : 'down'} numeric>
              {perfPct >= 0 ? '+' : ''}
              {perfPct.toFixed(2)}%
            </AppText>
          </View>
        </View>
        <AreaChart values={series.map((b) => b.equity)} baseline={0} height={130} emptyLabel="Not enough data yet" />
        {series.length >= 2 ? (
          <View style={styles.between}>
            {series.filter((_, i) => i % labelStep === 0).map((b, i) => (
              <AppText key={`${b.label}-${i}`} variant="micro" tone="tertiary">
                {b.label}
              </AppText>
            ))}
          </View>
        ) : null}
        <View style={[styles.perfRow, { borderTopColor: colors.border }]}>
          <PerfStat label="This Week" value={figures?.net.week ?? 0} />
          <PerfStat label="This Month" value={figures?.net.month ?? 0} />
          <PerfStat label="This Year" value={figures?.net.year ?? 0} />
        </View>
      </FCard>

      <Grid columns={2}>
        <Tile
          icon={<Badge tint={TINT.indigo}><LayersGlyph color={TINT.indigo} size={14} /></Badge>}
          big
          label="Open Positions"
          value={String(counts.open)}
          foot={`${counts.winning} Winning · ${counts.losing} Losing`}
        />
        <Tile
          icon={<Badge tint={TINT.green}><TargetGlyph color={TINT.green} size={14} /></Badge>}
          big
          label="Winning Rate"
          value={winRate === null ? '—' : `${winRate.toFixed(2)}%`}
          foot={`${figures?.closed?.wins ?? 0} Wins · ${figures?.closed?.losses ?? 0} Losses`}
        />
        <Tile icon={<Badge tint={TINT.purple}><ChartGlyph color={TINT.purple} size={14} /></Badge>} big label="Total Trades" value={String(totalTrades)} foot="All time" />
        <Tile
          icon={<Badge tint={TINT.sky}><InOutGlyph up color={TINT.sky} size={14} /></Badge>}
          label="Total Deposits"
          value={money(flows.totalDeposits)}
          foot={`Withdrawn ${money(flows.totalWithdrawals)}`}
        />
      </Grid>

      <FCard>
        <CardHeader title="Recent Transactions" action={{ label: 'View All', onPress: () => nav.go('history') }} />
        {recent.length === 0 ? (
          <AppText variant="caption" tone="tertiary" style={styles.center}>
            No transactions yet
          </AppText>
        ) : (
          recent.slice(0, 5).map(({ kind, row }) => {
            const dep = kind === 'deposit';
            return (
              <View key={`${kind}-${row.id}`} style={[styles.txn, { borderTopColor: colors.border }]}>
                <IconBadge tint={dep ? TINT.green : TINT.red} size={32}>
                  <InOutGlyph up={dep} color={dep ? TINT.green : TINT.red} size={14} />
                </IconBadge>
                <View style={styles.flex}>
                  <AppText variant="label" weight="600" numberOfLines={1}>
                    {dep ? 'Deposit' : 'Withdrawal Request'}
                    {row.method && row.method !== '—' ? ` via ${row.method}` : ''}
                  </AppText>
                  <AppText variant="caption" tone="tertiary">
                    {fmtDT(row.createdAt)}
                  </AppText>
                </View>
                <View style={styles.right}>
                  <AppText variant="label" weight="700" tone={dep ? 'up' : 'down'} numeric>
                    {dep ? '+' : '-'}
                    {money(toUsd(toNumber(row.amount), row.currency, rate))}
                  </AppText>
                  <StatusBadge status={row.status} />
                </View>
              </View>
            );
          })
        )}
      </FCard>

      <FCard>
        <CardHeader title="Recent Wallet Transactions" action={{ label: 'View All →', onPress: () => nav.go('history') }} />
        {recent.length === 0 ? (
          <AppText variant="caption" tone="tertiary" style={styles.center}>
            No wallet transactions yet
          </AppText>
        ) : (
          recent.slice(0, 8).map(({ kind, row }) => {
            const dep = kind === 'deposit';
            const note = 'note' in row ? row.note : null;
            return (
              <View key={`w-${kind}-${row.id}`} style={[styles.txn, { borderTopColor: colors.border }]}>
                <View style={styles.flex}>
                  <View style={styles.inline}>
                    <Tag label={dep ? 'Deposit' : 'Withdrawal'} tone={dep ? 'up' : 'down'} />
                    <AppText variant="caption" tone="tertiary">
                      Main Wallet
                    </AppText>
                  </View>
                  <AppText variant="caption" tone="secondary" numberOfLines={1}>
                    {note || `${dep ? 'Deposit' : 'Withdrawal'}${row.method && row.method !== '—' ? ` · ${row.method}` : ''}`}
                  </AppText>
                  <AppText variant="micro" tone="tertiary">
                    {fmtDT(row.createdAt)}
                  </AppText>
                </View>
                <View style={styles.right}>
                  <AppText variant="label" weight="700" tone={dep ? 'up' : 'down'} numeric>
                    {dep ? '+' : '-'}
                    {money(toUsd(toNumber(row.amount), row.currency, rate))}
                  </AppText>
                  <StatusBadge status={row.status} />
                </View>
              </View>
            );
          })
        )}
      </FCard>
    </View>
  );
});

const Badge = ({ tint, children }: { tint: string; children: React.ReactNode }): React.JSX.Element => (
  <IconBadge tint={tint} size={28}>
    {children}
  </IconBadge>
);

const BreakRow = ({ tint, icon, label, value }: { tint: string; icon: React.ReactNode; label: string; value: string }): React.JSX.Element => (
  <View style={styles.breakRow}>
    <IconBadge tint={tint} size={32}>
      {icon}
    </IconBadge>
    <AppText variant="caption" tone="tertiary" weight="700" uppercase style={styles.flex}>
      {label}
    </AppText>
    <AppText variant="label" weight="700" numeric>
      {value}
    </AppText>
  </View>
);

const PerfStat = ({ label, value }: { label: string; value: number }): React.JSX.Element => (
  <View style={styles.perfStat}>
    <AppText variant="micro" tone="tertiary" weight="700" uppercase>
      {label}
    </AppText>
    <AppText variant="label" weight="700" tone={value >= 0 ? 'up' : 'down'} numeric numberOfLines={1} adjustsFontSizeToFit>
      {signedMoney(value)}
    </AppText>
  </View>
);

const HeaderBtn = ({ primary = false, label, icon, onPress }: { primary?: boolean; label: string; icon: React.ReactNode; onPress: () => void }): React.JSX.Element => {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => [
        styles.headerBtn,
        {
          backgroundColor: primary ? colors.accent : colors.surface,
          borderColor: primary ? colors.accent : colors.border,
          opacity: pressed ? 0.85 : 1,
        },
      ]}
    >
      {icon}
      <AppText variant="label" weight="700" tone={primary ? 'onAccent' : 'default'}>
        {label}
      </AppText>
    </Pressable>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  shrink: { flexShrink: 1 },
  stack: { gap: spacing.lg },
  center: { textAlign: 'center' },
  white: { color: '#FFFFFF' },
  inline: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
  row2: { flexDirection: 'row', gap: spacing.md },
  row3: { flexDirection: 'row', gap: spacing.sm },
  big: { fontSize: 30, letterSpacing: -0.5 },
  breakRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  walletHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.lg },
  solid: { width: 48, height: 48, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  purpleBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm, borderRadius: 10, paddingVertical: spacing.lg },
  accRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: spacing.md },
  accBadge: { width: 34, height: 34, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  right: { alignItems: 'flex-end', gap: 2 },
  rangeSel: { minWidth: 130 },
  perfRow: { flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth, paddingTop: spacing.md, gap: spacing.sm },
  perfStat: { flex: 1, alignItems: 'center', gap: 2 },
  txn: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: spacing.md },
  headerBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: spacing.md,
  },
});
