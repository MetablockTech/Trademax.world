import { useIsFocused } from '@react-navigation/native';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, StyleSheet, View } from 'react-native';

import { adaptBrokerEvent, brokerApi } from '@/api/broker.api';
import { Banner } from '@/components/common/Feedback';
import { AppText } from '@/components/common/Text';
import { spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import { useToastStore } from '@/store/toastStore';
import type { BrokerPortfolio as Portfolio, BrokerPosition } from '@/types/broker';
import {
  PORTFOLIO_POLL_MS,
  POSITIONS_POLL_MS,
  STREAM_FRESH_MS,
  brokerPriceDecimals,
  headlinePnl,
  openPositions,
  orderPriceCurrency,
  positionSideLabel,
  sumPositionsPnl,
} from '@/utils/brokerTerminal';
import { isNormalisedError, normaliseError } from '@/utils/errors';
import { formatClock, formatPercent, formatPrice } from '@/utils/format';
import { wsManager } from '@/websocket/WebSocketManager';

import { CloseConfirmSheet, PnlText, Stat, TerminalCard, brokerMoney } from './terminalUi';
import type { MtInk } from './mtInk';

/**
 * Portfolio — the Broker Terminal's portfolio: the broker's
 * funds, positions and holdings, every figure the BROKER's own.
 *
 * ── HOW IT STAYS CURRENT ──────────────────────────────────────────────
 * A streaming broker pushes positions and funds on `user:broker`. Otherwise
 * two polls pull them, at the server's own cache lifetimes — the full summary
 * every 8 s and positions alone every 3 s; faster would only re-read the
 * cache and spend the broker's rate limit. While a stream has spoken
 * recently the positions poll stands down. Both stop while this screen is
 * out of focus or the app is in the background.
 *
 * The headline Total P&L swaps the positions' share for the fresh one, so it
 * never quotes an 8-second-old number while the rows under it move.
 *
 * ── THE PRESERVATION RULE ─────────────────────────────────────────────
 * A background tick that fails leaves the last good snapshot on screen; only
 * a first load that fails says so in place of the figures.
 * ──────────────────────────────────────────────────────────────────────
 */
export const BrokerPortfolio = ({
  ink,
  broker,
  markets,
  refreshSignal,
  onChanged,
}: {
  ink: MtInk;
  broker: string;
  markets: readonly string[] | null;
  refreshSignal: number;
  onChanged: () => void;
}): React.JSX.Element => {
  const { colors } = useTheme();
  const focused = useIsFocused();
  const showToast = useToastStore((s) => s.show);

  const [data, setData] = useState<Portfolio | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [closing, setClosing] = useState<BrokerPosition | null>(null);
  const [busy, setBusy] = useState(false);

  const dataRef = useRef<Portfolio | null>(null);
  const positionsPnlAtSummary = useRef(0);
  const streamedAt = useRef(0);
  const inFlight = useRef(false);
  const positionsInFlight = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const apply = (next: Portfolio): void => {
    dataRef.current = next;
    setData(next);
    setUpdatedAt(Date.now());
  };

  const load = useCallback(
    async (force = false, background = false) => {
      if (inFlight.current && !force) return;
      inFlight.current = true;
      try {
        const next = await brokerApi.portfolio(broker, { force });
        if (!alive.current) return;
        positionsPnlAtSummary.current = sumPositionsPnl(next.positions);
        apply(next);
        setError(null);
      } catch (err) {
        // A blip on a background tick must not wipe a good snapshot off screen.
        if (alive.current && (!background || !dataRef.current)) {
          setError((isNormalisedError(err) ? err : normaliseError(err, 'broker.portfolio')).message);
        }
      } finally {
        inFlight.current = false;
      }
    },
    [broker],
  );

  useEffect(() => {
    dataRef.current = null;
    setData(null);
    void load();
  }, [load]);
  useEffect(() => {
    if (refreshSignal) void load(true);
  }, [refreshSignal, load]);

  // The slow heartbeat — it also notices a stream that went quiet, and it
  // re-reads holdings, which no stream covers.
  useEffect(() => {
    if (!focused) return undefined;
    const id = setInterval(() => {
      if (AppState.currentState !== 'active') return;
      void load(false, true);
    }, PORTFOLIO_POLL_MS);
    return () => clearInterval(id);
  }, [focused, load]);

  // The fast lane: positions only, unless the broker is pushing them.
  useEffect(() => {
    if (!focused) return undefined;
    const id = setInterval(() => {
      if (AppState.currentState !== 'active' || positionsInFlight.current) return;
      if (Date.now() - streamedAt.current < STREAM_FRESH_MS) return;
      const current = dataRef.current;
      if (!current || current.positions.length === 0) return;
      positionsInFlight.current = true;
      brokerApi
        .positions(broker)
        .then((rows) => {
          if (alive.current && dataRef.current) apply({ ...dataRef.current, positions: rows });
        })
        .catch(() => {
          /* the summary tick is the backstop */
        })
        .finally(() => {
          positionsInFlight.current = false;
        });
    }, POSITIONS_POLL_MS);
    return () => clearInterval(id);
  }, [focused, broker]);

  // Pushed portfolio state, for a broker that streams.
  useEffect(
    () =>
      wsManager.subscribe('user:broker', (raw) => {
        const event = adaptBrokerEvent(raw);
        const current = dataRef.current;
        if (!event || !current || (event.type !== 'positions' && event.type !== 'funds')) return;
        // Another linked account's stream is not this portfolio's.
        if (event.broker && event.broker !== broker.toUpperCase()) return;
        if (event.type === 'positions') {
          streamedAt.current = Date.now();
          apply({ ...current, positions: event.positions });
        } else if (event.type === 'funds') {
          streamedAt.current = Date.now();
          apply({ ...current, funds: event.funds });
        }
      }),
    [broker],
  );

  const confirmClose = async (): Promise<void> => {
    if (!closing) return;
    setBusy(true);
    try {
      await brokerApi.closePosition(broker, closing);
      showToast({ tone: 'accent', title: `${closing.symbol} position closed` });
      setClosing(null);
      void load(true);
      onChanged();
    } catch (err) {
      const e = isNormalisedError(err) ? err : normaliseError(err, 'broker.closePosition');
      showToast({ tone: 'down', title: 'Not closed', message: e.message });
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const funds = data?.funds ?? null;
  // The broker's own currency; before funds arrive, the market's (an Indian
  // broker's figures are rupees) — never a guess. Unknown prints bare numbers.
  const currency = funds?.currency ?? orderPriceCurrency(markets);
  const positions = openPositions(data?.positions ?? []);
  const holdings = data?.holdings ?? [];
  const totalPnl = data ? headlinePnl(data.totals.totalPnl, positionsPnlAtSummary.current, data.positions) : null;

  if (data === null) {
    return (
      <TerminalCard ink={ink} title="Funds & margin" testID="broker-portfolio">
        {error ? (
          <AppText variant="body" style={[styles.note, { color: colors.down }]}>
            {error}
          </AppText>
        ) : (
          <ActivityIndicator style={styles.note} color={ink.link} />
        )}
      </TerminalCard>
    );
  }

  return (
    <View testID="broker-portfolio">
      {data.errors.length > 0 ? (
        <Banner tone="warning" message={`Partly loaded — ${data.errors.map((e) => e.message || e.code).join('; ')}`} />
      ) : null}
      {error ? <Banner tone="danger" message={error} /> : null}

      <TerminalCard
        ink={ink}
        title="Funds & margin"
        subtitle={updatedAt ? `Updated ${formatClock(updatedAt)}` : undefined}
        right={
          <Pressable accessibilityRole="button" hitSlop={8} onPress={() => void load(true)}>
            <AppText variant="label" weight="600" style={{ color: ink.link }}>
              Refresh
            </AppText>
          </Pressable>
        }
      >
        {funds && !funds.tradeAllowed ? (
          <Banner
            tone="danger"
            message={`${broker} has trading switched off for this account. Figures still read, but orders will be refused until that is resolved with ${broker}.`}
          />
        ) : null}
        <View style={styles.stats}>
          <Stat ink={ink} label="Available cash" value={brokerMoney(funds?.availableCash, currency)} />
          <Stat ink={ink} label="Used margin" value={brokerMoney(funds?.utilizedMargin, currency)} />
          <Stat ink={ink} label="Total balance" value={brokerMoney(funds?.totalBalance, currency)} />
          <Stat ink={ink} label="Withdrawable" value={brokerMoney(funds?.withdrawableBalance, currency)} />
        </View>
        <View style={[styles.total, { borderTopColor: ink.divider }]}>
          <AppText variant="label" style={{ color: ink.muted }}>
            Total P&L
          </AppText>
          <PnlText value={totalPnl} currency={currency} size="heading" />
        </View>
      </TerminalCard>

      <TerminalCard ink={ink} title="Positions" subtitle={`${positions.length} open`}>
        {positions.length === 0 ? (
          <AppText variant="body" style={[styles.note, { color: ink.muted }]}>
            No open positions.
          </AppText>
        ) : (
          positions.map((p, i) => (
            <View key={`${p.securityId ?? p.symbol}:${i}`} style={[styles.row, { borderTopColor: ink.divider }]}>
              <View style={styles.rowTop}>
                <AppText
                  variant="micro"
                  weight="700"
                  style={{ color: p.side === 'BUY' ? colors.up : p.side === 'SELL' ? colors.down : ink.muted }}
                >
                  {positionSideLabel(p.side)}
                </AppText>
                <AppText variant="label" weight="700" style={[styles.flex, { color: ink.text }]} numberOfLines={1}>
                  {`${p.symbol}${p.exchange ? ` · ${p.exchange}` : ''}`}
                </AppText>
                <PnlText value={p.pnl} currency={currency} />
              </View>
              <View style={styles.rowTop}>
                <AppText variant="caption" numeric style={[styles.flex, { color: ink.muted }]}>
                  {`${p.qty} @ ${formatPrice(p.averagePrice, brokerPriceDecimals(p.averagePrice))} → ${formatPrice(p.lastPrice, brokerPriceDecimals(p.lastPrice))}`}
                </AppText>
                <Pressable accessibilityRole="button" hitSlop={8} onPress={() => setClosing(p)}>
                  <AppText variant="label" weight="700" style={{ color: colors.down }}>
                    Close
                  </AppText>
                </Pressable>
              </View>
            </View>
          ))
        )}
      </TerminalCard>

      <TerminalCard ink={ink} title="Holdings" subtitle={holdings.length ? `${holdings.length} held` : undefined}>
        {holdings.length === 0 ? (
          <AppText variant="body" style={[styles.note, { color: ink.muted }]}>
            No holdings.
          </AppText>
        ) : (
          holdings.map((h, i) => (
            <View key={`${h.symbol}:${i}`} style={[styles.row, { borderTopColor: ink.divider }]}>
              <View style={styles.rowTop}>
                <AppText variant="label" weight="700" style={[styles.flex, { color: ink.text }]} numberOfLines={1}>
                  {`${h.symbol}${h.exchange ? ` · ${h.exchange}` : ''}`}
                </AppText>
                <PnlText value={h.pnl} currency={currency} />
              </View>
              <AppText variant="caption" numeric style={{ color: ink.muted }}>
                {`${h.quantity} @ ${brokerMoney(h.averagePrice, currency)} · now ${brokerMoney(h.currentPrice, currency)}` +
                  (h.pnlPercent !== null ? ` · ${formatPercent(h.pnlPercent)}` : '')}
              </AppText>
            </View>
          ))
        )}
      </TerminalCard>

      <CloseConfirmSheet
        target={closing}
        broker={broker}
        busy={busy}
        onCancel={() => setClosing(null)}
        onConfirm={() => void confirmClose()}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  note: { paddingHorizontal: spacing.xl, paddingVertical: spacing.xl },
  stats: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: spacing.xl, paddingVertical: spacing.md },
  total: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.lg,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  row: { paddingHorizontal: spacing.xl, paddingVertical: spacing.lg, gap: spacing.xs, borderTopWidth: StyleSheet.hairlineWidth },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
});
