import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { atmIv, marketsApi, type OptionChain } from '@/api/markets.api';
import { Chip, IconButton } from '@/components/common/Button';
import { Segmented } from '@/components/common/Controls';
import { ErrorView, LoadingView } from '@/components/common/Feedback';
import { BackIcon } from '@/components/common/MenuIcons';
import { Header, Screen, SectionTitle } from '@/components/common/Screen';
import { AppText } from '@/components/common/Text';
import { QuoteCard, QuoteRow } from '@/components/markets/MarketItems';
import { radius, spacing } from '@/constants/theme';
import { useMarketCatalog, useMarketRows } from '@/hooks/useMarketCatalog';
import { useSymbolSubscriptions } from '@/hooks/useQuote';
import { useTheme } from '@/hooks/useTheme';
import { openWebDestination } from '@/navigation/openWebDestination';
import type { MoreStackParamList } from '@/navigation/types';
import { formatPrice } from '@/utils/format';
import { INSIGHT_UNDERLYINGS, fmtExpiry, fnoGroups, fnoRowTarget, type MarketRow } from '@/utils/markets';

type Props = NativeStackScreenProps<MoreStackParamList, 'Fno'>;

/**
 * Futures & Options (/fno): top traded
 * (equity / commodities), F&O stock gainers and losers, index / stock /
 * commodity futures, and the option insight (the real ATM IV from the
 * validated chain). Built only on what the platform carries — no open
 * interest, PCR or max pain.
 */
export const FnoScreen = ({ navigation }: Props): React.JSX.Element => {
  const { colors } = useTheme();
  const { instruments, loading, error, reload } = useMarketCatalog();
  const rows = useMarketRows(instruments);
  const g = useMemo(() => fnoGroups(rows), [rows]);

  const [topTab, setTopTab] = useState<'equity' | 'commodity'>('equity');
  const [moverTab, setMoverTab] = useState<'gainers' | 'losers'>('gainers');
  const [insightU, setInsightU] = useState<string>(INSIGHT_UNDERLYINGS[0]);
  const [insight, setInsight] = useState<OptionChain | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const topCards = topTab === 'equity' ? g.topEquity : g.topCommodity;
  const moverRows = moverTab === 'gainers' ? g.gainers : g.losers;

  useSymbolSubscriptions(
    useMemo(
      () =>
        [...new Set([...topCards, ...moverRows, ...g.indexFutures, ...g.stockFutures, ...g.commodityFutures].map((r) => r.instrument.symbol))],
      [g.commodityFutures, g.indexFutures, g.stockFutures, moverRows, topCards],
    ),
  );

  useEffect(() => {
    let live = true;
    marketsApi
      .optionChain(insightU)
      .then((c) => live && setInsight(c))
      .catch(() => live && setInsight(null));
    return () => {
      live = false;
    };
  }, [insightU]);

  const openRow = useCallback(
    (r: MarketRow) => {
      const t = fnoRowTarget(r);
      if (t.kind === 'chain') navigation.navigate('OptionChain', { underlying: t.underlying });
      else openWebDestination(navigation, { kind: 'instrument', symbol: t.symbol });
    },
    [navigation],
  );
  const openSymbol = useCallback(
    (symbol: string) => openWebDestination(navigation, { kind: 'instrument', symbol }),
    [navigation],
  );

  const iv = atmIv(insight);
  const futureRows: { title: string; rows: MarketRow[] }[] = [
    { title: 'Top traded index futures', rows: g.indexFutures },
    { title: 'Top traded stock futures', rows: g.stockFutures },
    { title: 'Top traded commodity futures', rows: g.commodityFutures },
  ];

  return (
    <Screen sunken edges={['top']}>
      <Header
        title="Futures & Options"
        left={
          <IconButton onPress={navigation.goBack} accessibilityLabel="Back">
            <BackIcon />
          </IconButton>
        }
        right={
          <Pressable onPress={() => navigation.navigate('OptionChain')} hitSlop={8} accessibilityRole="link">
            <AppText variant="caption" tone="accent" weight="700">
              Option chain ›
            </AppText>
          </Pressable>
        }
      />
      {loading && instruments.length === 0 ? (
        <LoadingView label="Loading F&O" />
      ) : error && instruments.length === 0 ? (
        <ErrorView error={error} onRetry={() => void reload()} />
      ) : (
        <ScrollView
          contentContainerStyle={styles.body}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                void reload().finally(() => setRefreshing(false));
              }}
              tintColor={colors.accent}
            />
          }
        >
          <AppText variant="caption" tone="secondary">
            Live index & stock futures, MCX commodities and real option-chain insight.
          </AppText>

          <View>
            <SectionTitle>Top traded</SectionTitle>
            <Segmented
              options={[
                { value: 'equity', label: 'Equity' },
                { value: 'commodity', label: 'Commodities' },
              ]}
              value={topTab}
              onChange={setTopTab}
            />
            {topCards.length ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.cards}>
                {topCards.map((r) => (
                  <QuoteCard key={r.instrument.symbol} instrument={r.instrument} onPress={() => openRow(r)} />
                ))}
              </ScrollView>
            ) : (
              <AppText variant="caption" tone="tertiary" style={styles.center}>
                No instruments yet.
              </AppText>
            )}
          </View>

          {g.gainers.length || g.losers.length ? (
            <View>
              <SectionTitle>F&O Stocks</SectionTitle>
              <Segmented
                options={[
                  { value: 'gainers', label: 'Gainers' },
                  { value: 'losers', label: 'Losers' },
                ]}
                value={moverTab}
                onChange={setMoverTab}
              />
              <View style={[styles.block, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                {moverRows.map((r, i) => (
                  <QuoteRow key={r.instrument.symbol} instrument={r.instrument} rank={i + 1} showVolume onPress={() => openRow(r)} />
                ))}
              </View>
            </View>
          ) : null}

          {futureRows.map((s) =>
            s.rows.length ? (
              <View key={s.title}>
                <SectionTitle>{s.title}</SectionTitle>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.cards}>
                  {s.rows.map((r) => (
                    <QuoteCard
                      key={r.instrument.symbol}
                      instrument={r.instrument}
                      caption={r.instrument.expiryDate ? `Exp ${fmtExpiry(r.instrument.expiryDate)}` : undefined}
                      onPress={() => openSymbol(r.instrument.symbol)}
                    />
                  ))}
                </ScrollView>
              </View>
            ) : null,
          )}

          <View>
            <SectionTitle>Option insight</SectionTitle>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
              {INSIGHT_UNDERLYINGS.map((u) => (
                <Chip key={u} compact label={u} active={insightU === u} onPress={() => setInsightU(u)} />
              ))}
            </ScrollView>
            <View style={styles.tiles}>
              <Tile label={`${insightU} forward`} value={insight?.spot ? formatPrice(insight.spot, 2) : '—'} />
              <Tile label="ATM strike" value={insight?.atm ?? '—'} />
              <Tile label="ATM IV" value={iv !== null ? `${iv.toFixed(1)}%` : 'N/A'} />
            </View>
            <Pressable
              onPress={() => navigation.navigate('OptionChain', { underlying: insightU })}
              hitSlop={8}
              accessibilityRole="link"
              style={styles.chainLink}
            >
              <AppText variant="caption" tone="accent" weight="700">
                {`Open ${insightU} option chain ›`}
              </AppText>
            </Pressable>
          </View>
        </ScrollView>
      )}
    </Screen>
  );
};

const Tile = ({ label, value }: { label: string; value: string }): React.JSX.Element => {
  const { colors } = useTheme();
  return (
    <View style={[styles.tile, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <AppText variant="micro" tone="tertiary" weight="700" uppercase numberOfLines={1}>
        {label}
      </AppText>
      <AppText variant="label" weight="700" numeric numberOfLines={1}>
        {value}
      </AppText>
    </View>
  );
};

const styles = StyleSheet.create({
  body: { padding: spacing.md, gap: spacing.lg, paddingBottom: spacing.xxl * 2 },
  cards: { gap: spacing.sm, paddingRight: spacing.md, paddingTop: spacing.sm },
  chips: { gap: spacing.xs, paddingRight: spacing.md },
  block: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.lg, overflow: 'hidden', marginTop: spacing.sm },
  center: { textAlign: 'center', padding: spacing.xl },
  tiles: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
  tile: { flex: 1, borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, padding: spacing.md, gap: 2 },
  chainLink: { marginTop: spacing.sm },
});
