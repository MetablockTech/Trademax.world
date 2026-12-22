import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { brokerApi } from '@/api/broker.api';
import { Banner } from '@/components/common/Feedback';
import { AppText } from '@/components/common/Text';
import { spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import { useToastStore } from '@/store/toastStore';
import type { BrokerOrder, BrokerPosition } from '@/types/broker';
import {
  brokerPriceDecimals,
  canCancel,
  linkOpenPositions,
  openPositions,
  orderPriceCurrency,
  orderRowKey,
  orderTypeLabel,
} from '@/utils/brokerTerminal';
import { toNumber } from '@/utils/decimal';
import { isNormalisedError, normaliseError } from '@/utils/errors';
import { EMPTY, formatDateTime, formatMoney, formatPrice } from '@/utils/format';

import { CloseConfirmSheet, SideTag, StatusChip, TerminalCard } from './terminalUi';
import type { MtInk } from './mtInk';

/**
 * Orders — the Broker Terminal's order book.
 *
 * Our own records merged with the broker's live book (`source: 'all'`), so an
 * order that never reached the broker, and a trade opened in the broker's own
 * terminal, both show. Refreshes on demand and whenever the terminal bumps
 * `refreshSignal` (a placement, a close, a `user:broker` order event).
 *
 * ── A FILLED ORDER CAN STILL HOLD A POSITION ──────────────────────────
 * A filled order is history — nothing left to cancel — but on an MT account
 * that order IS the open position, and this is the list the trader is
 * looking at when they want out. Positions ride along with the orders so a
 * filled row can say OPEN and offer Close; if that lookup fails the orders
 * still show, they just offer no Close.
 *
 * ── THE PRESERVATION RULE ─────────────────────────────────────────────
 * A failed refresh says so above the list. It never empties a list the
 * trader is reading.
 * ──────────────────────────────────────────────────────────────────────
 */
export const BrokerOrderBook = ({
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
  const showToast = useToastStore((s) => s.show);
  const priceCurrency = orderPriceCurrency(markets);

  const [orders, setOrders] = useState<BrokerOrder[] | null>(null);
  const [positions, setPositions] = useState<BrokerPosition[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [closing, setClosing] = useState<{ order: BrokerOrder; position: BrokerPosition } | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const load = useCallback(
    async (force = false) => {
      try {
        const [rows, held] = await Promise.all([
          brokerApi.orders(broker, { force }),
          brokerApi.positions(broker).catch(() => [] as BrokerPosition[]),
        ]);
        if (!alive.current) return;
        setOrders(rows);
        setPositions(openPositions(held));
        setError(null);
      } catch (err) {
        if (!alive.current) return;
        setError((isNormalisedError(err) ? err : normaliseError(err, 'broker.orders')).message);
      }
    },
    [broker],
  );

  useEffect(() => {
    setOrders(null);
    void load();
  }, [load]);
  useEffect(() => {
    if (refreshSignal) void load(true);
  }, [refreshSignal, load]);

  const cancel = async (o: BrokerOrder): Promise<void> => {
    if (!o.clientOrderId) return;
    setBusyKey(orderRowKey(o));
    try {
      await brokerApi.cancelOrder(o.clientOrderId);
      showToast({ tone: 'accent', title: 'Cancellation submitted' });
      void load(true);
      onChanged();
    } catch (err) {
      const e = isNormalisedError(err) ? err : normaliseError(err, 'broker.cancelOrder');
      showToast({ tone: 'down', title: 'Not cancelled', message: e.message });
    } finally {
      if (alive.current) setBusyKey(null);
    }
  };

  const confirmClose = async (): Promise<void> => {
    if (!closing) return;
    const { order, position } = closing;
    setBusyKey(orderRowKey(order));
    try {
      // The POSITION's own id, not the order's — on a hedging account they
      // are different trades and "the EURUSD position" would be ambiguous.
      await brokerApi.closePosition(broker, position);
      showToast({ tone: 'accent', title: `${order.symbol} position closed` });
      setClosing(null);
      void load(true);
      onChanged();
    } catch (err) {
      const e = isNormalisedError(err) ? err : normaliseError(err, 'broker.closePosition');
      showToast({ tone: 'down', title: 'Not closed', message: e.message });
    } finally {
      if (alive.current) setBusyKey(null);
    }
  };

  const openByKey = linkOpenPositions(orders ?? [], positions);

  return (
    <TerminalCard
      ink={ink}
      title="Orders"
      subtitle={orders && orders.length ? `${orders.length} order${orders.length === 1 ? '' : 's'}` : undefined}
      right={
        <Pressable accessibilityRole="button" hitSlop={8} onPress={() => void load(true)}>
          <AppText variant="label" weight="600" style={{ color: ink.link }}>
            Refresh
          </AppText>
        </Pressable>
      }
      testID="broker-order-book"
    >
      {error && orders ? <Banner tone="danger" message={error} /> : null}
      {orders === null ? (
        error ? (
          <AppText variant="body" style={[styles.note, { color: colors.down }]}>
            {error}
          </AppText>
        ) : (
          <ActivityIndicator style={styles.note} color={ink.link} />
        )
      ) : orders.length === 0 ? (
        <AppText variant="body" style={[styles.note, { color: ink.muted }]}>
          No orders yet.
        </AppText>
      ) : (
        orders.map((o) => {
          const key = orderRowKey(o);
          const held = openByKey.get(key) ?? null;
          const busy = busyKey === key;
          const filledPart = toNumber(o.filledQty) > 0 && o.filledQty !== o.qty ? `${o.filledQty}/${o.qty}` : o.qty;
          const price =
            o.orderType === 'MARKET'
              ? 'MKT'
              : priceCurrency
                ? formatMoney(o.price, priceCurrency)
                : formatPrice(o.price, brokerPriceDecimals(o.price));
          return (
            <View key={key} style={[styles.row, { borderTopColor: ink.divider }]}>
              <View style={styles.rowTop}>
                <SideTag side={o.side} />
                <AppText variant="label" weight="700" style={{ color: ink.text }}>
                  {o.symbol}
                </AppText>
                {o.exchange ? (
                  <AppText variant="caption" style={{ color: ink.muted }}>
                    {o.exchange}
                  </AppText>
                ) : null}
                <View style={styles.flex} />
                <StatusChip status={o.status} />
              </View>
              <View style={styles.rowMid}>
                <AppText variant="caption" numeric style={{ color: ink.muted }}>
                  {`${filledPart} · ${price} · ${orderTypeLabel(o.orderType)}`}
                </AppText>
                {held ? (
                  <AppText variant="micro" weight="700" style={{ color: colors.up }}>
                    OPEN
                  </AppText>
                ) : /FILLED/.test(o.status) ? (
                  <AppText variant="micro" weight="600" style={{ color: ink.muted }}>
                    CLOSED
                  </AppText>
                ) : null}
              </View>
              {o.statusMessage && o.status === 'REJECTED' ? (
                <AppText variant="caption" style={{ color: colors.down }}>
                  {o.statusMessage}
                </AppText>
              ) : null}
              <View style={styles.rowBottom}>
                <AppText variant="micro" numeric style={{ color: ink.muted }}>
                  {o.createdAt ? formatDateTime(o.createdAt) : EMPTY}
                </AppText>
                {canCancel(o) ? (
                  <Pressable accessibilityRole="button" disabled={busy} hitSlop={8} onPress={() => void cancel(o)}>
                    <AppText variant="label" weight="700" style={{ color: colors.down, opacity: busy ? 0.5 : 1 }}>
                      {busy ? '…' : 'Cancel'}
                    </AppText>
                  </Pressable>
                ) : held ? (
                  <Pressable
                    accessibilityRole="button"
                    disabled={busy}
                    hitSlop={8}
                    onPress={() => setClosing({ order: o, position: held })}
                  >
                    <AppText variant="label" weight="700" style={{ color: colors.down, opacity: busy ? 0.5 : 1 }}>
                      {busy ? '…' : 'Close'}
                    </AppText>
                  </Pressable>
                ) : null}
              </View>
            </View>
          );
        })
      )}

      <CloseConfirmSheet
        target={closing ? { side: closing.order.side, qty: closing.position.qty, symbol: closing.order.symbol } : null}
        broker={broker}
        busy={closing ? busyKey === orderRowKey(closing.order) : false}
        onCancel={() => setClosing(null)}
        onConfirm={() => void confirmClose()}
      />
    </TerminalCard>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1 },
  note: { paddingHorizontal: spacing.xl, paddingVertical: spacing.xl },
  row: {
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.lg,
    gap: spacing.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  rowMid: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  rowBottom: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
});
