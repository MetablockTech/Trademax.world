import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Linking, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { marketsApi, upcomingEvents, type CalendarEvent, type Headline } from '@/api/markets.api';
import { Chip } from '@/components/common/Button';
import { Segmented } from '@/components/common/Controls';
import { DrawerButton } from '@/components/common/DrawerButton';
import { EmptyState, ErrorView, LoadingView } from '@/components/common/Feedback';
import { Header, Screen, SectionTitle } from '@/components/common/Screen';
import { AppText } from '@/components/common/Text';
import { QuoteCard, QuoteRow } from '@/components/markets/MarketItems';
import { radius, spacing } from '@/constants/theme';
import { useMarketCatalog, useMarketRows } from '@/hooks/useMarketCatalog';
import { useSymbolSubscriptions } from '@/hooks/useQuote';
import { useTheme } from '@/hooks/useTheme';
import { openWebDestination } from '@/navigation/openWebDestination';
import type { MoreStackParamList } from '@/navigation/types';
import { formatDateTime, formatPercent } from '@/utils/format';
import {
  MARKET_COPY,
  MOVER_TABS,
  marketSlice,
  mostTraded,
  movers,
  sectorStats,
  type MarketId,
  type MoverTab,
  type SectorDef,
} from '@/utils/markets';

type Props = NativeStackScreenProps<MoreStackParamList, 'Markets'>;

const MARKETS: readonly MarketId[] = ['GLOBAL', 'INDIA', 'CRYPTO'];

/**
 * Markets (/explore, /explore/india,
 * /explore/crypto): most traded, market movers with the sector and
 * asset-class filters, sectors trending today, and the economic calendar
 * (Global, Crypto) or stocks in the news (India). India also leads to the
 * F&O home and the option chain.
 *
 * No "Your activity" card or "Products & Tools" tiles: positions and orders
 * live in the Portfolio tab, and every product is already a row in this
 * drawer.
 */
export const MarketsScreen = ({ navigation }: Props): React.JSX.Element => {
  const { colors } = useTheme();
  const { instruments, loading, error, reload } = useMarketCatalog();
  const rows = useMarketRows(instruments);

  const [market, setMarket] = useState<MarketId>('GLOBAL');
  const [tab, setTab] = useState<MoverTab>('Gainers');
  const [categories, setCategories] = useState<string[]>([]);
  const [sector, setSector] = useState<SectorDef | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const [headlines, setHeadlines] = useState<Headline[]>([]);
  const [calendar, setCalendar] = useState<{ enabled: boolean; events: CalendarEvent[] } | null>(null);

  const copy = MARKET_COPY[market];
  const slice = useMemo(() => marketSlice(rows, market), [market, rows]);
  const top = useMemo(() => mostTraded(slice), [slice]);
  const moverRows = useMemo(() => movers(slice, tab, { sector, categories }), [categories, sector, slice, tab]);
  const sectors = useMemo(() => sectorStats(slice), [slice]);

  // Live prices for what is on screen — not the whole catalog.
  const shown = useMemo(
    () => [...new Set([...top, ...moverRows].map((r) => r.instrument.symbol))],
    [moverRows, top],
  );
  useSymbolSubscriptions(shown);

  // A filter from one market means nothing in another.
  useEffect(() => {
    setCategories([]);
    setSector(null);
  }, [market]);

  const loadSide = useCallback(async () => {
    const [news, cal] = await Promise.allSettled([marketsApi.stocksInNews(), marketsApi.economicCalendar()]);
    if (news.status === 'fulfilled') setHeadlines(news.value);
    if (cal.status === 'fulfilled') setCalendar(cal.value);
  }, []);

  useEffect(() => {
    void loadSide();
  }, [loadSide]);

  const open = useCallback(
    (symbol: string) => openWebDestination(navigation, { kind: 'instrument', symbol }),
    [navigation],
  );

  const onRefresh = (): void => {
    setRefreshing(true);
    void Promise.all([reload(), loadSide()]).finally(() => setRefreshing(false));
  };

  const events = useMemo(
    () => (calendar?.enabled ? upcomingEvents(calendar.events, Date.now(), 8) : []),
    [calendar],
  );

  return (
    <Screen sunken edges={['top']}>
      <Header title="Markets" subtitle={copy.title} left={<DrawerButton />} />
      <View style={styles.segment}>
        <Segmented
          options={MARKETS.map((m) => ({ value: m, label: MARKET_COPY[m].label }))}
          value={market}
          onChange={setMarket}
        />
      </View>

      {loading && instruments.length === 0 ? (
        <LoadingView label="Loading markets" />
      ) : error && instruments.length === 0 ? (
        <ErrorView error={error} onRetry={() => void reload()} />
      ) : (
        <ScrollView
          contentContainerStyle={styles.body}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} />}
        >
          <AppText variant="caption" tone="secondary">
            {copy.subtitle}
          </AppText>

          {market === 'INDIA' ? (
            <View style={styles.links}>
              <LinkCard title="Futures & Options" note="Index, stock & MCX futures" onPress={() => navigation.navigate('Fno')} />
              <LinkCard title="Option chain" note="Strikes, premiums & greeks" onPress={() => navigation.navigate('OptionChain')} />
            </View>
          ) : null}

          {slice.length === 0 ? (
            <EmptyState title="No instruments here yet" message="This market has nothing listed for your account." />
          ) : (
            <>
              <View>
                <SectionTitle>Most traded</SectionTitle>
                <AppText variant="micro" tone="tertiary" style={styles.note}>
                  {copy.mostTraded}
                </AppText>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.cards}>
                  {top.map((r) => (
                    <QuoteCard key={r.instrument.symbol} instrument={r.instrument} onPress={() => open(r.instrument.symbol)} />
                  ))}
                </ScrollView>
              </View>

              <View>
                <SectionTitle>Market movers</SectionTitle>
                <AppText variant="micro" tone="tertiary" style={styles.note}>
                  {copy.movers}
                </AppText>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
                  {MOVER_TABS.map((t) => (
                    <Chip key={t} label={t} active={tab === t} onPress={() => setTab(t)} />
                  ))}
                </ScrollView>
                {copy.categories.length ? (
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[styles.chips, styles.chipsGap]}>
                    {copy.categories.map((c) => (
                      <Chip
                        key={c.key}
                        compact
                        label={c.label}
                        active={categories.includes(c.key)}
                        onPress={() =>
                          setCategories((prev) => (prev.includes(c.key) ? prev.filter((k) => k !== c.key) : [...prev, c.key]))
                        }
                      />
                    ))}
                  </ScrollView>
                ) : null}
                {sector ? (
                  <Pressable onPress={() => setSector(null)} style={styles.sectorTag} accessibilityRole="button">
                    <AppText variant="caption" tone="accent" weight="600">
                      {`Sector: ${sector.label} ×`}
                    </AppText>
                  </Pressable>
                ) : null}
                <View style={[styles.block, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                  {moverRows.length ? (
                    moverRows.map((r, i) => (
                      <QuoteRow
                        key={r.instrument.symbol}
                        instrument={r.instrument}
                        rank={i + 1}
                        showVolume={tab === 'Most Active'}
                        onPress={() => open(r.instrument.symbol)}
                      />
                    ))
                  ) : (
                    <AppText variant="caption" tone="tertiary" style={styles.center}>
                      Nothing matches these filters.
                    </AppText>
                  )}
                </View>
              </View>

              {sectors.length ? (
                <View>
                  <SectionTitle>Sectors trending today</SectionTitle>
                  <View style={[styles.block, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                    {sectors.map((s, i) => {
                      const active = sector?.key === s.def.key;
                      const total = s.gainers + s.losers;
                      return (
                        <Pressable
                          key={s.def.key}
                          onPress={() => setSector(active ? null : s.def)}
                          android_ripple={{ color: colors.surfaceSunken }}
                          style={[
                            styles.sector,
                            i ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border } : null,
                            active ? { backgroundColor: colors.accentSoft } : null,
                          ]}
                          accessibilityRole="button"
                          accessibilityState={{ selected: active }}
                        >
                          <View style={styles.flex}>
                            <AppText variant="label" weight="700">
                              {s.def.label}
                            </AppText>
                            <AppText variant="micro" tone="tertiary" numberOfLines={1}>
                              {`${s.count} instrument${s.count === 1 ? '' : 's'}${s.top ? ` · top ${s.top.instrument.symbol}` : ''}`}
                            </AppText>
                            {total > 0 ? (
                              <View style={[styles.breadth, { backgroundColor: colors.down }]}>
                                <View style={{ flex: s.gainers, backgroundColor: colors.up }} />
                                <View style={{ flex: s.losers }} />
                              </View>
                            ) : null}
                          </View>
                          <View style={styles.right}>
                            <AppText variant="label" weight="700" numeric tone={s.perf > 0 ? 'up' : s.perf < 0 ? 'down' : 'tertiary'}>
                              {formatPercent(s.perf)}
                            </AppText>
                            <AppText variant="micro" tone="tertiary" numeric>
                              {`${s.gainers}▲ ${s.losers}▼`}
                            </AppText>
                          </View>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              ) : null}
            </>
          )}

          {market === 'INDIA' ? (
            headlines.length ? (
              <View>
                <SectionTitle>Stocks in news today</SectionTitle>
                <View style={[styles.block, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                  {headlines.map((h, i) => (
                    <Pressable
                      key={h.id}
                      onPress={() => void Linking.openURL(h.url).catch(() => undefined)}
                      android_ripple={{ color: colors.surfaceSunken }}
                      style={[styles.headline, i ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border } : null]}
                      accessibilityRole="link"
                    >
                      <AppText variant="label" weight="600" numberOfLines={3}>
                        {h.title}
                      </AppText>
                      <AppText variant="micro" tone="tertiary">
                        {[h.symbol, h.source, h.publishedAt ? formatDateTime(h.publishedAt) : null].filter(Boolean).join(' · ')}
                      </AppText>
                    </Pressable>
                  ))}
                </View>
              </View>
            ) : null
          ) : events.length ? (
            <View>
              <SectionTitle>Economic calendar</SectionTitle>
              <View style={[styles.block, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                {events.map((e, i) => (
                  <View key={e.id} style={[styles.event, i ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border } : null]}>
                    <View style={styles.flex}>
                      <AppText variant="label" weight="600" numberOfLines={2}>
                        {e.event}
                      </AppText>
                      <AppText variant="micro" tone="tertiary">
                        {[formatDateTime(e.date), e.currency || e.country].filter(Boolean).join(' · ')}
                      </AppText>
                      {e.forecast || e.previous ? (
                        <AppText variant="micro" tone="secondary">
                          {[e.forecast ? `Forecast ${e.forecast}` : null, e.previous ? `Previous ${e.previous}` : null].filter(Boolean).join(' · ')}
                        </AppText>
                      ) : null}
                    </View>
                    <AppText
                      variant="micro"
                      weight="700"
                      uppercase
                      tone={e.impact === 'HIGH' ? 'down' : e.impact === 'MEDIUM' ? 'warning' : 'tertiary'}
                    >
                      {e.impact}
                    </AppText>
                  </View>
                ))}
              </View>
            </View>
          ) : null}

          <LinkCard
            title="Your positions"
            note="Open positions and orders are on the Portfolio tab"
            onPress={() => openWebDestination(navigation, { kind: 'tab', tab: 'Trade' })}
          />
        </ScrollView>
      )}
    </Screen>
  );
};

const LinkCard = ({ title, note, onPress }: { title: string; note: string; onPress: () => void }): React.JSX.Element => {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.link, { backgroundColor: colors.surface, borderColor: colors.border, opacity: pressed ? 0.75 : 1 }]}
      accessibilityRole="button"
    >
      <View style={styles.flex}>
        <AppText variant="label" weight="700">
          {title}
        </AppText>
        <AppText variant="micro" tone="tertiary">
          {note}
        </AppText>
      </View>
      <AppText variant="label" tone="accent">
        ›
      </AppText>
    </Pressable>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  right: { alignItems: 'flex-end', gap: 2 },
  segment: { padding: spacing.md, paddingBottom: 0 },
  body: { padding: spacing.md, gap: spacing.lg, paddingBottom: spacing.xxl * 2 },
  note: { marginTop: -spacing.xs, marginBottom: spacing.sm },
  cards: { gap: spacing.sm, paddingRight: spacing.md },
  chips: { gap: spacing.xs, paddingRight: spacing.md },
  chipsGap: { marginTop: spacing.xs },
  sectorTag: { marginTop: spacing.sm },
  block: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.lg, overflow: 'hidden', marginTop: spacing.sm },
  center: { textAlign: 'center', padding: spacing.xl },
  links: { gap: spacing.sm },
  link: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.lg,
    padding: spacing.md,
  },
  sector: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md },
  breadth: { flexDirection: 'row', height: 4, borderRadius: 2, overflow: 'hidden', marginTop: 4, maxWidth: 160 },
  headline: { padding: spacing.md, gap: 2 },
  event: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md, padding: spacing.md },
});
