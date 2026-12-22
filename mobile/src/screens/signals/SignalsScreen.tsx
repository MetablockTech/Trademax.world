import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp, NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, TextInput, View } from 'react-native';

import { signalsApi, type Rating, type ReadingBlock, type Signal, type SignalStats, type Technicals } from '@/api/signals.api';
import { Chip } from '@/components/common/Button';
import { DrawerButton } from '@/components/common/DrawerButton';
import { EmptyState, ErrorView, LoadingView } from '@/components/common/Feedback';
import { Header, Screen } from '@/components/common/Screen';
import { AppText } from '@/components/common/Text';
import { radius, spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import type { MoreStackParamList, RootStackParamList } from '@/navigation/types';
import type { NormalisedError } from '@/types/api';
import { isNormalisedError, normaliseError } from '@/utils/errors';
import { formatDate } from '@/utils/format';

type Props = NativeStackScreenProps<MoreStackParamList, 'Signals'>;
type RootNav = NativeStackNavigationProp<RootStackParamList>;

/**
 * Signals & Analysis.
 *
 *   Signals    the broker's desk calls: side, entry, stop-loss, targets,
 *              followed live by the server (targets reached ✓, stop hit,
 *              expired). Refreshed every 15 s while the screen is open.
 *   Analysis   the server's technical reading of any symbol and timeframe:
 *              summary gauge, oscillators, moving averages, pivots and a
 *              suggested setup (stop 1.5 × ATR, targets 1R / 2R / 3R).
 *
 * Both are read-only: trading happens on the order ticket, as everywhere else.
 */
const TFS = ['5m', '15m', '30m', '1h', '4h', '1d', '1w'] as const;
const REFRESH_MS = 15_000;

const RATING_LABEL: Record<Rating, string> = {
  STRONG_BUY: 'Strong Buy', BUY: 'Buy', NEUTRAL: 'Neutral', SELL: 'Sell', STRONG_SELL: 'Strong Sell',
};
const ratingTone = (r: Rating | undefined): 'up' | 'down' | 'secondary' =>
  (r === 'BUY' || r === 'STRONG_BUY' ? 'up' : r === 'SELL' || r === 'STRONG_SELL' ? 'down' : 'secondary');

const STATUS_LABEL: Record<Signal['status'], string> = {
  ACTIVE: 'Active', TARGET_HIT: 'Target hit', SL_HIT: 'Stop-loss hit', EXPIRED: 'Expired', CLOSED: 'Closed', CANCELLED: 'Withdrawn',
};

const px = (v: number | null | undefined, p: number): string =>
  (v == null || !Number.isFinite(v) ? '—' : v.toFixed(Math.min(Math.max(p, 0), 8)));

export const SignalsScreen = (_props: Props): React.JSX.Element => {
  const rootNavigation = useNavigation<RootNav>();
  const [tab, setTab] = useState<'signals' | 'analysis'>('signals');

  // The order ticket is a root modal, as from Quotes; the chart is a tab
  // inside the drawer (`Main` → `Tabs`), as InstrumentDetail opens it.
  const openTicket = useCallback(
    (s: Signal) => rootNavigation.navigate('OrderTicket', { symbol: s.symbol, side: s.side }),
    [rootNavigation],
  );
  const openChart = useCallback(
    (symbol: string) =>
      rootNavigation.navigate('Main', {
        screen: 'Tabs',
        params: { screen: 'Charts', params: { screen: 'ChartView', params: { symbol } } },
      } as never),
    [rootNavigation],
  );
  return (
    <Screen sunken edges={['top']}>
      <Header title="Signals & Analysis" subtitle="Research desk · technical analysis" left={<DrawerButton />} />
      <View style={styles.segment}>
        <Chip label="Signals" active={tab === 'signals'} onPress={() => setTab('signals')} />
        <Chip label="Technical analysis" active={tab === 'analysis'} onPress={() => setTab('analysis')} />
      </View>
      {tab === 'signals' ? (
        <SignalsList onTrade={openTicket} onChart={openChart} />
      ) : (
        <Analysis />
      )}
    </Screen>
  );
};

/* ── Signals ─────────────────────────────────────────────────────────── */

interface CardActions {
  onTrade: (s: Signal) => void;
  onChart: (symbol: string) => void;
}

const SignalsList = ({ onTrade, onChart }: CardActions): React.JSX.Element => {
  const { colors } = useTheme();
  const [status, setStatus] = useState<'active' | 'closed' | 'all'>('active');
  const [items, setItems] = useState<Signal[]>([]);
  const [stats, setStats] = useState<SignalStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<NormalisedError | null>(null);
  const ticket = useRef(0);

  const load = useCallback(async () => {
    const mine = ++ticket.current;
    try {
      const [list, st] = await Promise.all([signalsApi.list(status), signalsApi.stats().catch(() => null)]);
      if (mine !== ticket.current) return;
      setItems(list);
      if (st) setStats(st);
      setError(null);
    } catch (e) {
      if (mine !== ticket.current) return;
      setError(isNormalisedError(e) ? e : normaliseError(e, 'signals.list'));
    } finally {
      if (mine === ticket.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [status]);

  useEffect(() => {
    setLoading(true);
    void load();
    const t = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(t);
  }, [load]);

  return (
    <View style={styles.flex}>
      <View style={styles.filters}>
        {(['active', 'closed', 'all'] as const).map((s) => (
          <Chip key={s} compact label={s === 'active' ? 'Active' : s === 'closed' ? 'Closed' : 'All'} active={status === s} onPress={() => setStatus(s)} />
        ))}
        {stats ? (
          <AppText variant="caption" tone="tertiary" style={styles.stats}>
            {stats.active} active{stats.hitRate != null ? ` · ${stats.hitRate}% hit a target` : ''}
          </AppText>
        ) : null}
      </View>
      {loading && items.length === 0 ? (
        <LoadingView label="Loading signals" />
      ) : error && items.length === 0 ? (
        <ErrorView error={error} onRetry={() => void load()} />
      ) : (
        <FlatList
          data={items}
          keyExtractor={(s) => s.id}
          renderItem={({ item }) => <SignalCard s={item} onTrade={onTrade} onChart={onChart} />}
          contentContainerStyle={items.length === 0 ? styles.emptyList : styles.list}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={colors.accent} />}
          ListEmptyComponent={<EmptyState title={`No ${status === 'all' ? '' : status} signals`} message="Check the Technical analysis tab for any symbol." />}
          ListFooterComponent={
            items.length ? (
              <AppText variant="micro" tone="tertiary" style={styles.disclaimer}>
                Signals are research, not advice. Trading carries risk.
              </AppText>
            ) : null
          }
        />
      )}
    </View>
  );
};

const SignalCard = ({ s, onTrade, onChart }: CardActions & { s: Signal }): React.JSX.Element => {
  const { colors } = useTheme();
  const buy = s.side === 'BUY';
  const active = s.status === 'ACTIVE';
  const statusTone = s.status === 'TARGET_HIT' ? 'up' : s.status === 'SL_HIT' ? 'down' : active ? 'accent' : 'tertiary';
  return (
    <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <View style={styles.rowBetween}>
        <View style={styles.row}>
          <View style={[styles.sideTag, { backgroundColor: buy ? colors.upSoft : colors.downSoft }]}>
            <AppText variant="micro" weight="700" tone={buy ? 'up' : 'down'}>{s.side}</AppText>
          </View>
          <View>
            <AppText variant="heading" weight="700">{s.symbol}</AppText>
            <AppText variant="micro" tone="tertiary">
              {s.timeframe} · {s.createdAt ? formatDate(s.createdAt) : ''}
            </AppText>
          </View>
        </View>
        <AppText variant="caption" weight="700" tone={statusTone}>{STATUS_LABEL[s.status]}</AppText>
      </View>

      <View style={styles.levels}>
        <Level label="Entry" value={px(s.entry, s.precision)} />
        <Level label="Stop-loss" value={px(s.stopLoss, s.precision)} tone="down" />
        <Level label={active ? 'Live' : 'Closed at'} value={px(active ? s.livePrice : s.closePrice, s.precision)} />
      </View>

      <View style={styles.targets}>
        {s.targets.map((t, i) => {
          const hit = i < s.targetsHit;
          return (
            <View key={i} style={[styles.target, { borderColor: hit ? colors.up : colors.border, backgroundColor: hit ? colors.upSoft : 'transparent' }]}>
              <AppText variant="caption" numeric weight={hit ? '700' : '500'} tone={hit ? 'up' : 'secondary'}>
                T{i + 1} {px(t, s.precision)}{hit ? ' ✓' : ''}
              </AppText>
            </View>
          );
        })}
        {s.movePct != null ? (
          <AppText variant="label" numeric weight="700" tone={s.movePct > 0 ? 'up' : s.movePct < 0 ? 'down' : 'tertiary'} style={styles.move}>
            {s.movePct > 0 ? '+' : ''}{s.movePct}%
          </AppText>
        ) : null}
      </View>

      {s.note ? <AppText variant="caption" tone="secondary">{s.note}</AppText> : null}

      <View style={styles.rowBetween}>
        <AppText variant="micro" tone="tertiary">
          {s.source === 'TECHNICAL' ? 'From technical analysis' : 'Analyst call'}
          {s.expiresAt && active ? ` · valid till ${formatDate(s.expiresAt)}` : ''}
        </AppText>
      </View>
      {active ? (
        <View style={styles.row}>
          <Pressable
            onPress={() => onChart(s.symbol)}
            style={[styles.action, { borderColor: colors.border }]}
            accessibilityRole="button"
          >
            <AppText variant="label" weight="600" tone="secondary">Chart</AppText>
          </Pressable>
          <Pressable
            onPress={() => onTrade(s)}
            style={[styles.action, styles.actionWide, { backgroundColor: buy ? colors.up : colors.down, borderColor: 'transparent' }]}
            accessibilityRole="button"
            accessibilityLabel={`${s.side} ${s.symbol}`}
          >
            <AppText variant="label" weight="700" tone="inverse">{s.side} {s.symbol}</AppText>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
};

const Level = ({ label, value, tone }: { label: string; value: string; tone?: 'down' }): React.JSX.Element => {
  const { colors } = useTheme();
  return (
    <View style={[styles.level, { backgroundColor: tone === 'down' ? colors.downSoft : colors.surfaceSunken }]}>
      <AppText variant="micro" tone="tertiary" uppercase>{label}</AppText>
      <AppText variant="label" numeric weight="700" tone={tone ?? 'default'}>{value}</AppText>
    </View>
  );
};

/* ── Technical analysis ──────────────────────────────────────────────── */

const Analysis = (): React.JSX.Element => {
  const { colors } = useTheme();
  const [input, setInput] = useState('EURUSD');
  const [symbol, setSymbol] = useState('EURUSD');
  const [tf, setTf] = useState<(typeof TFS)[number]>('1h');
  const [data, setData] = useState<Technicals | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<NormalisedError | null>(null);
  const ticket = useRef(0);

  const load = useCallback(async () => {
    if (!symbol) return;
    const mine = ++ticket.current;
    setLoading(true);
    try {
      const t = await signalsApi.technicals(symbol, tf);
      if (mine !== ticket.current) return;
      setData(t);
      setError(null);
    } catch (e) {
      if (mine !== ticket.current) return;
      setData(null);
      setError(isNormalisedError(e) ? e : normaliseError(e, 'signals.technicals'));
    } finally {
      if (mine === ticket.current) setLoading(false);
    }
  }, [symbol, tf]);

  useEffect(() => { void load(); }, [load]);

  const p = 5;
  return (
    <ScrollView contentContainerStyle={styles.list} keyboardShouldPersistTaps="handled">
      <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        <View style={styles.row}>
          <TextInput
            value={input}
            onChangeText={(t) => setInput(t.toUpperCase().replace(/[^A-Z0-9._-]/g, ''))}
            onSubmitEditing={() => setSymbol(input.trim())}
            placeholder="Symbol, e.g. EURUSD"
            placeholderTextColor={colors.textTertiary}
            autoCapitalize="characters"
            autoCorrect={false}
            returnKeyType="search"
            style={[styles.input, { color: colors.text, borderColor: colors.border, backgroundColor: colors.surfaceAlt }]}
          />
          <Pressable
            onPress={() => setSymbol(input.trim())}
            style={[styles.go, { backgroundColor: colors.accent }]}
            accessibilityRole="button"
          >
            <AppText variant="label" weight="700" tone="onAccent">Analyse</AppText>
          </Pressable>
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tfs}>
          {TFS.map((t) => <Chip key={t} compact label={t} active={tf === t} onPress={() => setTf(t)} />)}
        </ScrollView>
      </View>

      {loading && !data ? (
        <LoadingView label="Analysing" />
      ) : error ? (
        <ErrorView error={error} onRetry={() => void load()} />
      ) : data?.insufficient ? (
        <EmptyState title="Not enough history" message={data.message ?? undefined} />
      ) : data?.summary ? (
        <>
          <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <AppText variant="micro" tone="tertiary" uppercase>{data.symbol} · {data.timeframe} summary</AppText>
            <AppText variant="display" weight="700" tone={ratingTone(data.summary.rating)}>{RATING_LABEL[data.summary.rating]}</AppText>
            <AppText variant="caption" tone="tertiary">
              {data.summary.buy} buy · {data.summary.neutral} neutral · {data.summary.sell} sell · price {px(data.price, p)}
            </AppText>
            {data.setup ? (
              <View style={[styles.setup, { borderColor: colors.border }]}>
                <AppText variant="micro" tone="tertiary" uppercase>Suggested setup</AppText>
                <View style={styles.setupRow}>
                  <AppText variant="label" weight="700" tone={data.setup.side === 'BUY' ? 'up' : 'down'}>{data.setup.side}</AppText>
                  <AppText variant="label" numeric>Entry {px(data.setup.entry, p)}</AppText>
                  <AppText variant="label" numeric tone="down">SL {px(data.setup.stopLoss, p)}</AppText>
                </View>
                <View style={styles.setupRow}>
                  {data.setup.targets.map((t, i) => (
                    <AppText key={i} variant="label" numeric tone="up">T{i + 1} {px(t, p)}</AppText>
                  ))}
                </View>
                <AppText variant="micro" tone="tertiary">{data.setup.basis}. Not investment advice.</AppText>
              </View>
            ) : (
              <AppText variant="caption" tone="secondary">Neutral — no setup. Wait for the indicators to agree.</AppText>
            )}
          </View>
          {data.oscillators ? <BlockCard title="Oscillators" block={data.oscillators} /> : null}
          {data.movingAverages ? <BlockCard title="Moving averages" block={data.movingAverages} /> : null}
          {data.pivots ? (
            <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
              <AppText variant="micro" tone="tertiary" uppercase>Pivot points · ATR(14) {px(data.atr, p)}</AppText>
              {([['R3', 'r3'], ['R2', 'r2'], ['R1', 'r1'], ['Pivot', 'pivot'], ['S1', 's1'], ['S2', 's2'], ['S3', 's3']] as const).map(([l, k]) => (
                <View key={k} style={styles.rowBetween}>
                  <AppText variant="caption" tone={k.startsWith('r') ? 'down' : k.startsWith('s') ? 'up' : 'secondary'}>{l}</AppText>
                  <AppText variant="caption" numeric>{px(data.pivots?.[k] ?? null, p)}</AppText>
                </View>
              ))}
            </View>
          ) : null}
        </>
      ) : null}
    </ScrollView>
  );
};

const BlockCard = ({ title, block }: { title: string; block: ReadingBlock }): React.JSX.Element => {
  const { colors } = useTheme();
  return (
    <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <View style={styles.rowBetween}>
        <AppText variant="micro" tone="tertiary" uppercase>{title}</AppText>
        <AppText variant="label" weight="700" tone={ratingTone(block.rating)}>{RATING_LABEL[block.rating]}</AppText>
      </View>
      {block.items.map((x) => (
        <View key={x.name} style={[styles.rowBetween, styles.indRow, { borderTopColor: colors.border }]}>
          <AppText variant="caption" tone="secondary" style={styles.flex}>{x.name}</AppText>
          <AppText variant="caption" numeric style={styles.indValue}>{x.value == null ? '—' : String(x.value)}</AppText>
          <AppText variant="caption" weight="700" tone={x.action === 'BUY' ? 'up' : x.action === 'SELL' ? 'down' : 'tertiary'} style={styles.indAction}>
            {x.action === 'BUY' ? 'Buy' : x.action === 'SELL' ? 'Sell' : 'Neutral'}
          </AppText>
        </View>
      ))}
    </View>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1 },
  segment: { flexDirection: 'row', gap: spacing.md, paddingHorizontal: spacing.xl, paddingVertical: spacing.lg },
  filters: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.xl, paddingBottom: spacing.md },
  stats: { marginLeft: 'auto' },
  list: { padding: spacing.xl, gap: spacing.lg },
  emptyList: { flexGrow: 1, padding: spacing.xl },
  disclaimer: { textAlign: 'center', marginTop: spacing.md },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.lg, padding: spacing.xl, gap: spacing.lg },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
  sideTag: { paddingHorizontal: spacing.md, paddingVertical: spacing.xs, borderRadius: radius.sm },
  levels: { flexDirection: 'row', gap: spacing.md },
  level: { flex: 1, borderRadius: radius.md, paddingVertical: spacing.md, alignItems: 'center', gap: spacing.xxs },
  targets: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm },
  target: { borderWidth: 1, borderRadius: radius.md, paddingHorizontal: spacing.md, paddingVertical: spacing.xs },
  move: { marginLeft: 'auto' },
  action: { borderWidth: 1, borderRadius: radius.md, paddingVertical: spacing.md, paddingHorizontal: spacing.xl, alignItems: 'center' },
  actionWide: { flex: 1 },
  input: { flex: 1, borderWidth: 1, borderRadius: radius.md, paddingHorizontal: spacing.lg, paddingVertical: spacing.md, fontSize: 15 },
  go: { borderRadius: radius.md, paddingHorizontal: spacing.xl, paddingVertical: spacing.md },
  tfs: { gap: spacing.sm },
  setup: { borderWidth: 1, borderRadius: radius.md, padding: spacing.lg, gap: spacing.sm },
  setupRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.lg },
  indRow: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: spacing.sm },
  indValue: { width: 90, textAlign: 'right' },
  indAction: { width: 60, textAlign: 'right' },
});
