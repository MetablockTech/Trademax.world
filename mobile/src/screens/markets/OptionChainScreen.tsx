import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { marketsApi, type OptionChain, type OptionLeg } from '@/api/markets.api';
import { Button, Chip, IconButton } from '@/components/common/Button';
import { Banner, EmptyState, ErrorView, LoadingView } from '@/components/common/Feedback';
import { BackIcon } from '@/components/common/MenuIcons';
import { Header, Screen } from '@/components/common/Screen';
import { SearchField } from '@/components/common/SearchField';
import { AppText } from '@/components/common/Text';
import { radius, spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import { openWebDestination } from '@/navigation/openWebDestination';
import type { MoreStackParamList } from '@/navigation/types';
import type { NormalisedError } from '@/types/api';
import { isNormalisedError, normaliseError } from '@/utils/errors';
import { formatPrice } from '@/utils/format';
import { INDEX_UNDERLYINGS, fmtExpiry } from '@/utils/markets';

type Props = NativeStackScreenProps<MoreStackParamList, 'OptionChain'>;

const ROW_HEIGHT = 58;

/**
 * Option chain (/options): strikes ×
 * CE / PE for one expiry, the expiries to switch between, the futures on the
 * same underlying, and the server's own data-integrity notices.
 *
 * A premium the server judged untrustworthy shows "--", never 0.00; a stale
 * one is dimmed with "·". Tapping a premium or a future opens that contract.
 */
export const OptionChainScreen = ({ navigation, route }: Props): React.JSX.Element => {
  const { colors } = useTheme();
  const [underlying, setUnderlying] = useState((route.params?.underlying || 'NIFTY').toUpperCase());
  const [input, setInput] = useState(underlying);
  const [chain, setChain] = useState<OptionChain | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<NormalisedError | null>(null);
  const listRef = useRef<FlatList<OptionChain['rows'][number]>>(null);

  const load = useCallback(async (u: string, expiry?: string | null) => {
    setLoading(true);
    try {
      setChain(await marketsApi.optionChain(u, expiry));
      setError(null);
    } catch (e) {
      setChain(null);
      setError(isNormalisedError(e) ? e : normaliseError(e, 'markets.optionChain'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(underlying);
  }, [load, underlying]);

  const pick = (u: string): void => {
    const next = u.trim().toUpperCase();
    if (!next) return;
    setInput(next);
    setUnderlying(next);
  };

  const open = useCallback(
    (symbol: string) => openWebDestination(navigation, { kind: 'instrument', symbol }),
    [navigation],
  );

  const rows = useMemo(() => chain?.rows ?? [], [chain]);
  const atmIndex = useMemo(() => rows.findIndex((r) => r.strike === chain?.atm), [chain?.atm, rows]);

  // Land on the money: a chain opened at its lowest strike makes the trader
  // scroll past forty rows to reach the ones that trade.
  useEffect(() => {
    if (atmIndex > 3) {
      const t = setTimeout(() => listRef.current?.scrollToIndex({ index: Math.max(0, atmIndex - 3), animated: false }), 0);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [atmIndex]);

  const header = (
    <View style={styles.headerBlock}>
      {chain?.expiryBasisWarning ? (
        <Banner tone="warning" message="No same-expiry future — pricing uses a different-expiry forward (basis may be off)." />
      ) : null}
      <View style={styles.meta}>
        {chain?.spot ? (
          <AppText variant="label" weight="600">
            {`${chain.underlying} fwd: `}
            <AppText variant="label" weight="700" tone="accent" numeric>
              {formatPrice(chain.spot, 2)}
            </AppText>
          </AppText>
        ) : null}
        {chain?.lastUpdated ? (
          <AppText variant="micro" tone="tertiary">
            {`updated ${new Date(chain.lastUpdated).toLocaleTimeString()}`}
          </AppText>
        ) : null}
      </View>
      {chain?.expiries.length ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
          {chain.expiries.map((e) => (
            <Chip key={e} compact label={fmtExpiry(e)} active={e === chain.expiry} onPress={() => void load(underlying, e)} />
          ))}
        </ScrollView>
      ) : null}
      {chain?.futures.length ? (
        <View>
          <AppText variant="micro" tone="tertiary" weight="700" uppercase style={styles.label}>
            Futures
          </AppText>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
            {chain.futures.map((f) => (
              <Pressable
                key={f.symbol}
                onPress={() => open(f.symbol)}
                style={[styles.future, { borderColor: colors.border, backgroundColor: colors.surface }]}
                accessibilityRole="button"
                accessibilityLabel={`Trade ${f.symbol}`}
              >
                <AppText variant="micro" tone="tertiary">
                  {`${fmtExpiry(f.expiryDate)}${f.lotSize ? ` · lot ${f.lotSize}` : ''}`}
                </AppText>
                <AppText variant="label" weight="700" numeric>
                  {formatPrice(f.lastPrice, 2)}
                </AppText>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      ) : null}
      {rows.length ? (
        <View style={[styles.tableHead, { borderColor: colors.border, backgroundColor: colors.surfaceSunken }]}>
          <AppText variant="micro" tone="up" weight="700" style={styles.side}>
            CALL (CE)
          </AppText>
          <AppText variant="micro" tone="tertiary" weight="700" style={styles.strike}>
            Strike
          </AppText>
          <AppText variant="micro" tone="down" weight="700" style={[styles.side, styles.alignLeft]}>
            PUT (PE)
          </AppText>
        </View>
      ) : null}
    </View>
  );

  return (
    <Screen sunken edges={['top']}>
      <Header
        title="Option chain"
        subtitle={underlying}
        left={
          <IconButton onPress={navigation.goBack} accessibilityLabel="Back">
            <BackIcon />
          </IconButton>
        }
      />
      <View style={styles.controls}>
        <View style={styles.inputRow}>
          <View style={styles.flex}>
            <SearchField value={input} onChange={setInput} placeholder="Underlying (e.g. NIFTY)" onSubmit={pick} autoCapitalize="characters" />
          </View>
          <Button label="Load" size="sm" onPress={() => pick(input)} />
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
          {INDEX_UNDERLYINGS.map((u) => (
            <Chip key={u} compact label={u} active={underlying === u} onPress={() => pick(u)} />
          ))}
        </ScrollView>
      </View>

      {loading && !chain ? (
        <LoadingView label="Loading option chain" />
      ) : error && !chain ? (
        <ErrorView error={error} onRetry={() => void load(underlying)} />
      ) : !rows.length ? (
        <EmptyState title={`No options for ${underlying}`} message="Try another underlying, or a different expiry." />
      ) : (
        <FlatList
          ref={listRef}
          data={rows}
          keyExtractor={(r) => r.strike}
          ListHeaderComponent={header}
          getItemLayout={(_, index) => ({ length: ROW_HEIGHT, offset: ROW_HEIGHT * index, index })}
          onScrollToIndexFailed={() => undefined}
          contentContainerStyle={styles.list}
          renderItem={({ item }) => {
            const atm = item.strike === chain?.atm;
            return (
              <View
                style={[
                  styles.row,
                  { borderColor: colors.border, backgroundColor: atm ? colors.accentSoft : colors.surface },
                ]}
              >
                <LegCell leg={item.ce} tone="up" onOpen={open} />
                <View style={styles.strike}>
                  <AppText variant="label" weight="700" numeric tone={atm ? 'accent' : 'default'}>
                    {item.strike}
                  </AppText>
                  {atm ? (
                    <AppText variant="micro" tone="accent" weight="700">
                      ATM
                    </AppText>
                  ) : null}
                </View>
                <LegCell leg={item.pe} tone="down" onOpen={open} left />
              </View>
            );
          }}
        />
      )}
    </Screen>
  );
};

/** A premium and its greeks — "--" for a missing or rejected price, dimmed "·" when stale. */
const LegCell = ({
  leg,
  tone,
  onOpen,
  left = false,
}: {
  leg: OptionLeg | null;
  tone: 'up' | 'down';
  onOpen: (symbol: string) => void;
  left?: boolean;
}): React.JSX.Element => {
  if (!leg || !leg.valid || leg.ltp === null) {
    return (
      <View style={[styles.side, left ? styles.alignStart : styles.alignEnd]}>
        <AppText variant="label" tone="tertiary">
          --
        </AppText>
      </View>
    );
  }
  const iv = leg.iv !== null ? `${(leg.iv * 100).toFixed(1)}%` : 'N/A';
  return (
    <Pressable
      onPress={() => onOpen(leg.symbol)}
      style={[styles.side, left ? styles.alignStart : styles.alignEnd, { opacity: leg.stale ? 0.5 : 1 }]}
      accessibilityRole="button"
      accessibilityLabel={`Trade ${leg.symbol}`}
    >
      <AppText variant="label" weight="700" numeric tone={tone}>
        {`${formatPrice(leg.ltp, 2)}${leg.stale ? ' ·' : ''}`}
      </AppText>
      <AppText variant="micro" tone="tertiary" numeric numberOfLines={1}>
        {`IV ${iv} · δ ${leg.delta !== null ? leg.delta.toFixed(2) : '—'} · θ ${leg.theta !== null ? leg.theta.toFixed(1) : '—'}`}
      </AppText>
    </Pressable>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  controls: { padding: spacing.md, gap: spacing.sm },
  inputRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  chips: { gap: spacing.xs, paddingRight: spacing.md },
  headerBlock: { gap: spacing.md, paddingBottom: spacing.sm },
  meta: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: spacing.sm },
  label: { marginBottom: spacing.xs },
  future: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, paddingHorizontal: spacing.md, paddingVertical: spacing.xs },
  list: { paddingHorizontal: spacing.md, paddingBottom: spacing.xxl * 2 },
  tableHead: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderTopLeftRadius: radius.md,
    borderTopRightRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  row: {
    height: ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.md,
  },
  side: { flex: 1, minWidth: 0, textAlign: 'right' },
  alignLeft: { textAlign: 'left' },
  alignEnd: { alignItems: 'flex-end' },
  alignStart: { alignItems: 'flex-start' },
  strike: { width: 84, alignItems: 'center', textAlign: 'center' },
});
