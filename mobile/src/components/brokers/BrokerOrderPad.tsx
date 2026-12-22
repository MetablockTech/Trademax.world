import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { brokerApi } from '@/api/broker.api';
import { instrumentsApi } from '@/api/instruments.api';
import { Chip } from '@/components/common/Button';
import { NumericField, Segmented, TextField } from '@/components/common/Controls';
import { Banner } from '@/components/common/Feedback';
import { AppText } from '@/components/common/Text';
import { spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import { useToastStore } from '@/store/toastStore';
import type { BrokerFunds, BrokerOrderType, BrokerSide } from '@/types/broker';
import {
  MARKET_LABEL,
  PAD_EXCHANGES,
  PRODUCT_OPTIONS,
  VALIDITY_OPTIONS,
  ackMessage,
  buildPlaceBrokerOrder,
  classifyMarket,
  emptyOrderPad,
  isWrongMarket,
  marketOf,
  needsPrice,
  needsTrigger,
  newClientOrderId,
  orderPriceCurrency,
  orderTypesFor,
  padFundsAdvice,
  qtyFieldFor,
  validateOrderPad,
  type OrderPadForm,
} from '@/utils/brokerTerminal';
import { isNormalisedError, normaliseError } from '@/utils/errors';
import { currencySymbol } from '@/utils/format';

import { TerminalCard, brokerMoney } from './terminalUi';
import type { MtInk } from './mtInk';

/**
 * Place order — the Broker Terminal's order pad. The order goes to the
 * platform's /api/orders with the broker named, and the server
 * routes it to that broker's adapter; the trader's platform wallet is never
 * touched.
 *
 * ── THE FIELDS FOLLOW THE BROKER'S MARKET ─────────────────────────────
 * Exchange, product and validity exist only on an Indian exchange. An MT4/
 * MT5 broker is sized in LOTS and offers market / limit only. The catalogue
 * says which; nothing here names a broker.
 *
 * ── BEFORE IT GOES, SAY WHAT CAN BE KNOWN ─────────────────────────────
 * Whether this broker trades the typed symbol at all (a symbol the platform
 * catalogue does not know is never blocked), and what the broker's own
 * funds suggest — advisory: the broker's risk system decides, not this pad.
 *
 * ── ONE KEY PER ATTEMPT ───────────────────────────────────────────────
 * Each attempt carries a `clientOrderId`. If the request dies without an
 * answer, pressing the button again resends the SAME id and the server
 * treats it as the same order — a dropped response on a phone link can never
 * become two orders. The id is dropped once the server answers either way,
 * and whenever the order itself changes.
 * ──────────────────────────────────────────────────────────────────────
 */
export const BrokerOrderPad = ({
  ink,
  broker,
  markets,
  onPlaced,
}: {
  ink: MtInk;
  broker: string;
  markets: readonly string[] | null;
  onPlaced: () => void;
}): React.JSX.Element => {
  const { colors } = useTheme();
  const showToast = useToastStore((s) => s.show);
  const market = marketOf(markets);
  const isIndian = market === 'INDIAN';
  const orderTypes = orderTypesFor(market);
  const qtyField = qtyFieldFor(market);

  const [side, setSide] = useState<BrokerSide>('BUY');
  const [form, setForm] = useState<OrderPadForm>(emptyOrderPad);
  const [submitting, setSubmitting] = useState(false);
  const [funds, setFunds] = useState<BrokerFunds | null>(null);
  const [fundsTick, setFundsTick] = useState(0);
  const [symbolMarket, setSymbolMarket] = useState<string | null>(null);
  const attemptKey = useRef<string | null>(null);

  const set = <K extends keyof OrderPadForm>(key: K, value: OrderPadForm[K]): void => {
    attemptKey.current = null; // a changed order is a new attempt
    setForm((f) => ({ ...f, [key]: value }));
  };

  // A switch to a broker without stop orders can leave SL selected.
  useEffect(() => {
    if (!orderTypes.some((o) => o.value === form.orderType)) setForm((f) => ({ ...f, orderType: 'MARKET' }));
  }, [market]); // eslint-disable-line react-hooks/exhaustive-deps

  // The broker's own funds — advisory, re-read after each placement.
  useEffect(() => {
    let cancelled = false;
    brokerApi
      .funds(broker)
      .then((f) => { if (!cancelled) setFunds(f); })
      .catch(() => { if (!cancelled) setFunds(null); });
    return () => { cancelled = true; };
  }, [broker, fundsTick]);

  // Which market the typed symbol belongs to — an exact match only, 300 ms
  // after typing stops.
  useEffect(() => {
    const q = form.symbol.trim().toUpperCase();
    if (q.length < 2) {
      setSymbolMarket(null);
      return undefined;
    }
    const ctrl = new AbortController();
    const id = setTimeout(() => {
      instrumentsApi
        .search(q, ctrl.signal)
        .then((rows) => {
          if (ctrl.signal.aborted) return;
          const hit = rows.find((r) => r.instrument.symbol.toUpperCase() === q);
          setSymbolMarket(hit ? classifyMarket(hit.instrument) : null);
        })
        .catch(() => { if (!ctrl.signal.aborted) setSymbolMarket(null); });
    }, 300);
    return () => {
      clearTimeout(id);
      ctrl.abort();
    };
  }, [form.symbol]);

  // The symbol on a price label is the market's, looked up — rupees on an
  // Indian exchange, and none on MT (EURUSD is priced in the pair itself).
  const priceSymbol = currencySymbol(orderPriceCurrency(markets) ?? '');
  const priceLabel = (label: string): string => (priceSymbol ? `${label} (${priceSymbol})` : label);
  const brokerMarkets = markets && markets.length ? markets.map((m) => m.toUpperCase()) : null;
  const wrongMarket = isWrongMarket(brokerMarkets, symbolMarket);
  const advice = padFundsAdvice(form, side, funds);
  const symbol = form.symbol.trim().toUpperCase();

  const submit = async (): Promise<void> => {
    if (submitting) return;
    const refusal = validateOrderPad(form, { market, wrongMarket, broker });
    if (refusal) {
      showToast({ tone: 'down', title: refusal });
      return;
    }
    attemptKey.current = attemptKey.current ?? newClientOrderId();
    const req = buildPlaceBrokerOrder(form, side, { broker, market, clientOrderId: attemptKey.current });
    setSubmitting(true);
    try {
      const ack = await brokerApi.placeOrder(req);
      attemptKey.current = null;
      showToast({ tone: 'accent', title: ackMessage(ack, req, broker) });
      setFundsTick((n) => n + 1);
      setForm((f) => ({ ...f, qty: '' }));
      onPlaced();
    } catch (err) {
      const e = isNormalisedError(err) ? err : normaliseError(err, 'broker.placeOrder');
      // The server answered (it refused) → the next press is a new attempt.
      // No answer at all (a dropped link) → keep the id, so a retry is the
      // same order and not a second one.
      if (e.status !== undefined) attemptKey.current = null;
      showToast({ tone: 'down', title: 'Order not placed', message: e.message });
    } finally {
      setSubmitting(false);
    }
  };

  const sideHex = side === 'BUY' ? colors.up : colors.down;

  return (
    <TerminalCard
      ink={ink}
      title="Place order"
      subtitle={`Routes to your ${broker} account${market === 'FOREX' ? ' · sized in lots' : ''}`}
      testID="broker-order-pad"
    >
      <View style={styles.body}>
        <View style={styles.sides}>
          {(['BUY', 'SELL'] as const).map((s) => {
            const on = side === s;
            const hex = s === 'BUY' ? colors.up : colors.down;
            return (
              <Pressable
                key={s}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                onPress={() => {
                  attemptKey.current = null;
                  setSide(s);
                }}
                style={[
                  styles.side,
                  on ? { backgroundColor: hex } : { borderWidth: StyleSheet.hairlineWidth, borderColor: ink.divider },
                ]}
              >
                <AppText variant="label" weight="700" style={{ color: on ? '#FFFFFF' : ink.muted }}>
                  {s}
                </AppText>
              </Pressable>
            );
          })}
        </View>

        <TextField
          label="Symbol"
          value={form.symbol}
          onChange={(v) => set('symbol', v.toUpperCase())}
          placeholder={isIndian ? 'RELIANCE' : 'EURUSD'}
          autoCapitalize="characters"
        />

        {isIndian ? (
          <View style={styles.group}>
            <AppText variant="caption" style={{ color: ink.muted }}>
              Exchange
            </AppText>
            <View style={styles.chips}>
              {PAD_EXCHANGES.map((x) => (
                <Chip key={x} label={x} active={form.exchange === x} onPress={() => set('exchange', x)} compact />
              ))}
            </View>
          </View>
        ) : null}

        <NumericField
          label={qtyField.label}
          value={form.qty}
          onChange={(v) => set('qty', v)}
          placeholder={qtyField.placeholder}
          {...(qtyField.hint ? { hint: qtyField.hint } : {})}
        />

        <View style={styles.group}>
          <AppText variant="caption" style={{ color: ink.muted }}>
            Order type
          </AppText>
          <Segmented
            options={orderTypes}
            value={form.orderType}
            onChange={(v: BrokerOrderType) => set('orderType', v)}
          />
        </View>

        {isIndian ? (
          <>
            <View style={styles.group}>
              <AppText variant="caption" style={{ color: ink.muted }}>
                Product
              </AppText>
              <Segmented options={PRODUCT_OPTIONS} value={form.productType} onChange={(v) => set('productType', v)} />
            </View>
            <View style={styles.group}>
              <AppText variant="caption" style={{ color: ink.muted }}>
                Validity
              </AppText>
              <Segmented options={VALIDITY_OPTIONS} value={form.validity} onChange={(v) => set('validity', v)} />
            </View>
          </>
        ) : null}

        {needsPrice(form.orderType) ? (
          <NumericField
            label={priceLabel('Price')}
            value={form.price}
            onChange={(v) => set('price', v)}
            placeholder={isIndian ? '0.00' : '0.00000'}
          />
        ) : null}
        {needsTrigger(form.orderType) ? (
          <NumericField
            label={priceLabel('Trigger price')}
            value={form.triggerPrice}
            onChange={(v) => set('triggerPrice', v)}
            placeholder={isIndian ? '0.00' : '0.00000'}
          />
        ) : null}

        {wrongMarket && symbolMarket && brokerMarkets ? (
          <Banner
            tone="danger"
            message={
              `${broker} cannot trade ${symbol}. It is ${MARKET_LABEL[symbolMarket] ?? symbolMarket.toLowerCase()}, ` +
              `and ${broker} executes on ${brokerMarkets.map((m) => MARKET_LABEL[m] ?? m.toLowerCase()).join(' and ')}` +
              `${brokerMarkets.includes('INDIAN') ? ` (${PAD_EXCHANGES.join(', ')})` : ''}. ` +
              `Submitting it would only produce a rejection from ${broker}. Place it on your platform account from the order ticket instead.`
            }
          />
        ) : null}
        {!wrongMarket && advice.brokerBlocked ? (
          <Banner
            tone="danger"
            message={`${broker} has trading switched off for this account. Orders will be refused by the broker until that is resolved with them.`}
          />
        ) : null}
        {!wrongMarket && !advice.brokerBlocked && advice.noCash ? (
          <Banner
            tone="warning"
            message={
              `Your ${broker} account has ${brokerMoney(advice.cash, advice.currency)} available. A buy order is funded at the broker, ` +
              `not here — with nothing available this one is very likely to be rejected by ${broker}. Add funds at ${broker} first.`
            }
          />
        ) : null}
        {!wrongMarket && !advice.brokerBlocked && advice.shortCash ? (
          <Banner
            tone="warning"
            message={
              `This order is about ${brokerMoney(advice.estCost, advice.currency)} against ${brokerMoney(advice.cash, advice.currency)} ` +
              `available at ${broker}. It may be rejected — ${broker}, not this platform, decides. Intraday leverage can still allow it.`
            }
          />
        ) : null}

        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: submitting || wrongMarket }}
          disabled={submitting || wrongMarket}
          onPress={() => void submit()}
          style={[styles.submit, { backgroundColor: sideHex, opacity: submitting || wrongMarket ? 0.55 : 1 }]}
          testID="broker-order-submit"
        >
          <AppText variant="label" weight="700" style={styles.submitText}>
            {submitting ? 'Placing…' : `${side} ${symbol || 'order'}`}
          </AppText>
        </Pressable>
      </View>
    </TerminalCard>
  );
};

const styles = StyleSheet.create({
  body: { paddingHorizontal: spacing.xl, paddingVertical: spacing.lg, gap: spacing.lg },
  sides: { flexDirection: 'row', gap: spacing.md },
  side: { flex: 1, alignItems: 'center', paddingVertical: spacing.md + 2, borderRadius: 8 },
  group: { gap: spacing.xs },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  submit: { alignItems: 'center', paddingVertical: spacing.lg + 2, borderRadius: 10 },
  submitText: { color: '#FFFFFF', fontSize: 15 },
});
