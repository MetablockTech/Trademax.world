import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';

import { brokerApi } from '@/api/broker.api';
import { ExecuteOnField } from '@/components/brokers/ExecuteOnField';
import { Button, IconButton, SideButton } from '@/components/common/Button';
import { NumericField, Segmented, Stepper } from '@/components/common/Controls';
import { Banner } from '@/components/common/Feedback';
import { Divider, Header, Screen, SectionTitle, ValueRow } from '@/components/common/Screen';
import { AppText } from '@/components/common/Text';
import { radius, spacing } from '@/constants/theme';
import {
  ORDER_DESTINATION,
  ORDER_MODE,
  ORDER_SIDE,
  type OrderMode,
  type OrderSide,
} from '@/constants/trading';
import { useAccountBalance } from '@/hooks/useAccountBalance';
import { useLiveQuote } from '@/hooks/useQuote';
import { useTheme } from '@/hooks/useTheme';
import type { RootStackParamList } from '@/navigation/types';
import {
  estimateMargin,
  projectedOutcome,
  referencePrice,
  validateTicket,
  type ValidationResult,
} from '@/orders/validation';
import { useAccountStore, selectLeverage } from '@/store/accountStore';
import { useBrokerStore } from '@/store/brokerStore';
import { useInstrumentsStore } from '@/store/instrumentsStore';
import { useOrdersStore } from '@/store/ordersStore';
import { usePositionsStore } from '@/store/positionsStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useToastStore } from '@/store/toastStore';
import type { PlaceOrderRequest } from '@/types/trading';
import { EMPTY, formatMoney, formatPrice, formatSignedMoney } from '@/utils/format';
import { orderErrorMessage } from '@/utils/errors';
import { describeOrder } from '@/utils/orderMessage';
import { isNormalisedError } from '@/utils/errors';
import { resolveMarketStatus } from '@/utils/marketStatus';
import {
  brokerRoutingFor,
  isBrokerSelectable,
  isDemoAccount,
  noBrokerReason,
  symbolQuery,
  type SymbolAtBroker,
} from '@/utils/brokerRouting';
import { uniqueId } from '@/utils/scheduling';
import { KeyboardAvoider } from '@/components/common/KeyboardAvoider';

type Props = NativeStackScreenProps<RootStackParamList, 'OrderTicket'>;

const MODE_OPTIONS: readonly { value: OrderMode; label: string }[] = [
  { value: ORDER_MODE.MARKET, label: 'Market' },
  { value: ORDER_MODE.LIMIT, label: 'Pending' },
];

/**
 * How stale the broker list may be when a ticket opens — the web order
 * form's BROKER_ROUTING_TTL_MS. Connections change on the Brokers screen,
 * not while an order is typed, but a Dhan token expires every day.
 */
const BROKER_LIST_TTL_MS = 60_000;

/**
 * The order ticket.
 *
 * ── THE PRICE THE TRADER TYPED IS THE PRICE THAT IS SENT ──────────────
 * `price`, `stopLoss` and `takeProfit` are held in state as STRINGS and
 * handed to the API layer as strings. This screen never parses them into
 * numbers on the submit path, never rounds them to a tick, and never
 * substitutes the current market price for an empty or "unusual" value.
 *
 * Numbers ARE derived from them — for the margin estimate and the P&L
 * projection — but those derivations feed the display only. The request
 * body is built from the raw strings (spec 7).
 * ──────────────────────────────────────────────────────────────────────
 */
export const OrderTicketScreen = ({ route, navigation }: Props): React.JSX.Element => {
  const { colors } = useTheme();
  const { symbol, side: initialSide, price: initialPrice, volume: initialVolume } = route.params;

  const instrument = useInstrumentsStore((s) => s.bySymbol[symbol.toUpperCase()]);
  const loadInstrument = useInstrumentsStore((s) => s.loadInstrument);
  const quote = useLiveQuote(symbol);

  const accountId = useAccountStore((s) => s.selectedId);
  // Wording only — "Demo balance" on the platform option, and a louder
  // warning on a broker order. It does not decide whether a broker can be
  // picked: the broker account does not depend on the platform account.
  const accountType = useAccountStore(
    (st) => st.accounts.find((acc) => acc.id === st.selectedId)?.accountType ?? null,
  );
  const demo = isDemoAccount(accountType);
  const balance = useAccountBalance();
  const accountLeverage = useAccountStore(selectLeverage);
  const currency = balance?.currency ?? 'USD';

  const place = useOrdersStore((s) => s.place);
  const submitting = useOrdersStore((s) => s.submitting);
  const refetchPositions = usePositionsStore((s) => s.fetch);

  const showToast = useToastStore((s) => s.show);
  const defaultVolume = useSettingsStore((s) => s.defaultVolume);

  const [side, setSide] = useState<OrderSide>(initialSide ?? ORDER_SIDE.BUY);
  const [orderMode, setOrderMode] = useState<OrderMode>(
    initialPrice ? ORDER_MODE.LIMIT : ORDER_MODE.MARKET,
  );
  const [volume, setVolume] = useState(initialVolume || defaultVolume);
  const [price, setPrice] = useState(initialPrice ?? '');
  const [stopLoss, setStopLoss] = useState('');
  const [takeProfit, setTakeProfit] = useState('');

  const [submitError, setSubmitError] = useState<string | null>(null);

  /* ── Where this order executes ─────────────────────────────────────
   * The platform wallet, or one of the trader's own connected brokers — the
   * "Execute on" choice (utils/brokerRouting). It starts on the platform and
   * stays there until the trader picks a broker: connecting one is not
   * standing consent to send every order to a real, funded account at a
   * real exchange.
   */
  const brokers = useBrokerStore(useShallow((s) => s.brokers));
  const brokerConnections = useBrokerStore(useShallow((s) => s.connections));
  const brokerGate = useBrokerStore((s) => s.gate);
  const loadBrokers = useBrokerStore((s) => s.load);
  const markSymbolListed = useBrokerStore((s) => s.markSymbolListed);

  /** True once the trader has chosen a broker for this order. */
  const [toBroker, setToBroker] = useState(false);
  /** Which broker they chose — its name is kept for when it disappears. */
  const [brokerPick, setBrokerPick] = useState<{ broker: string; name: string } | null>(null);
  /**
   * The broker that was taken away mid-ticket. While set, BUY and SELL stay
   * disabled until the trader acknowledges the order now goes to the
   * platform. Flipping the destination QUIETLY is the bug the web calls out
   * by name: the next tap would send a platform order nobody asked for.
   */
  const [brokerLost, setBrokerLost] = useState<string | null>(null);
  /** The symbol check's answer, and the broker|symbol it was an answer FOR. */
  const [symbolCheck, setSymbolCheck] = useState<{ key: string; state: SymbolAtBroker } | null>(
    null,
  );

  useEffect(() => {
    if (Date.now() - useBrokerStore.getState().fetchedAt > BROKER_LIST_TTL_MS) void loadBrokers();
  }, [loadBrokers]);

  const routing = useMemo(
    () => brokerRoutingFor({
      instrument,
      brokers,
      connections: brokerConnections,
      gateOk: brokerGate === 'ok',
    }),
    [instrument, brokers, brokerConnections, brokerGate],
  );

  /** The broker they picked, while it is still on offer. */
  const pickedRoute = useMemo(
    () => (brokerPick ? routing.routes.find((r) => r.broker === brokerPick.broker) ?? null : null),
    [brokerPick, routing.routes],
  );
  /**
   * The broker the dropdown describes: their pick, else the default. It is
   * also the single source of the name on the warning and the `broker` code
   * in the payload, so the account named and the account traded are one.
   */
  const brokerRoute = pickedRoute ?? routing.routes[0] ?? null;

  // ── Does that broker list this symbol? ────────────────────────────
  // An account only holds the instruments ITS broker lists. The trader
  // should learn that here, not from a rejection after they commit.
  const routeCode = brokerRoute?.broker ?? null;
  const routeQuotable = brokerRoute?.quotable ?? false;
  const instrumentSymbol = instrument?.symbol ?? null;
  const brokerSymbols = useMemo(
    () => (instrument ? symbolQuery(instrument, routing.market) : null),
    [instrument, routing.market],
  );
  const checkKey = routeCode && brokerSymbols ? `${routeCode}|${brokerSymbols}` : null;
  const listed = useBrokerStore((s) =>
    routeCode && instrumentSymbol
      ? s.listedSymbols[`${routeCode}|${instrumentSymbol.toUpperCase()}`] === true
      : false,
  );
  // Derived, never carried over: an answer about one broker must not stand
  // for another. Switching brokers reads as "checking" until THAT broker
  // answers, rather than briefly wearing the previous broker's verdict.
  const symbolAtBroker: SymbolAtBroker = !checkKey
    ? 'idle'
    : !routeQuotable
      ? 'unknown'
      : listed
        ? 'ok'
        : symbolCheck?.key === checkKey
          ? symbolCheck.state
          : 'checking';

  useEffect(() => {
    if (!checkKey || !routeCode || !brokerSymbols || !routeQuotable || listed) return undefined;
    let cancelled = false;
    brokerApi
      .quotedCount(routeCode, brokerSymbols)
      .then((count) => {
        // Only a positive is remembered: an empty answer can also mean the
        // broker was briefly unreachable.
        if (count > 0 && instrumentSymbol) markSymbolListed(routeCode, instrumentSymbol);
        if (!cancelled) setSymbolCheck({ key: checkKey, state: count > 0 ? 'ok' : 'missing' });
      })
      // Could not tell is not the same as not listed — the order may go.
      .catch(() => {
        if (!cancelled) setSymbolCheck({ key: checkKey, state: 'unknown' });
      });
    return () => {
      cancelled = true;
    };
  }, [checkKey, routeCode, brokerSymbols, routeQuotable, listed, instrumentSymbol, markSymbolListed]);

  const brokerSelectable = isBrokerSelectable(brokerRoute, symbolAtBroker);

  // Losing the broker mid-ticket — its connection expired, the symbol turned
  // out not to be listed — moves the choice back to the platform, and SAYS
  // so. See `brokerLost`.
  useEffect(() => {
    if (!toBroker) return;
    if (!pickedRoute) {
      setBrokerLost(brokerPick?.name ?? 'Your broker');
      setToBroker(false);
      return;
    }
    if (symbolAtBroker === 'checking') return;
    if (!brokerSelectable) {
      setBrokerLost(pickedRoute.name);
      setToBroker(false);
    }
  }, [toBroker, pickedRoute, brokerPick, symbolAtBroker, brokerSelectable]);

  const choosePlatform = useCallback(() => {
    setBrokerLost(null);
    setSubmitError(null);
    setToBroker(false);
  }, []);

  const chooseBroker = useCallback(
    (code: string) => {
      const picked = routing.routes.find((r) => r.broker === code);
      if (!picked) return;
      setBrokerLost(null);
      setSubmitError(null);
      setBrokerPick({ broker: picked.broker, name: picked.name });
      setToBroker(true);
    },
    [routing.routes],
  );

  // One line when a broker IS connected but none can take this order. The
  // web shows nothing; a control that vanishes for some symbols reads as a bug.
  const brokerNote = useMemo(
    () => noBrokerReason({
      instrument,
      brokers,
      connections: brokerConnections,
      gateOk: brokerGate === 'ok',
      routing,
    }),
    [instrument, brokers, brokerConnections, brokerGate, routing],
  );

  const reconnect = useCallback(
    (code: string) => {
      navigation.navigate('Main', {
        screen: 'Tabs',
        params: { screen: 'More', params: { screen: 'ConnectBroker', params: { broker: code } } },
      });
    },
    [navigation],
  );

  /** The broker the order is going to, or null for the platform. */
  const venue = toBroker ? pickedRoute : null;

  // Hidden, not disabled-and-then-refused, for a broker that cannot attach
  // them: brokerExecution refuses the WHOLE order and places nothing when a
  // stop is sent to such a broker — right, because a stop the trader set on
  // a real order with no stop attached is the bug that check exists to kill.
  // But it is a submit-time refusal for something this screen already knows.
  const stopsAllowed = !venue || venue.protectiveStops;

  useEffect(() => {
    if (stopsAllowed) return;
    setStopLoss('');
    setTakeProfit('');
  }, [stopsAllowed]);

  useEffect(() => {
    if (!instrument) void loadInstrument(symbol);
  }, [instrument, loadInstrument, symbol]);

  const marketStatus = useMemo(
    () => (instrument ? resolveMarketStatus(instrument, quote) : 'unknown'),
    [instrument, quote],
  );

  /**
   * Seeds an empty limit price from the current market ONCE, when the
   * trader first switches to a pending order. After that the field is
   * theirs: it is never re-synced to the market, because a price that
   * moves while you are typing it is how the wrong order gets sent.
   */
  const switchMode = useCallback(
    (next: OrderMode) => {
      setOrderMode(next);
      if (next === ORDER_MODE.LIMIT && price === '' && instrument) {
        const reference = side === ORDER_SIDE.BUY ? quote?.ask : quote?.bid;
        if (reference) setPrice(Number(reference).toFixed(instrument.pricePrecision));
      }
    },
    [price, instrument, side, quote],
  );

  const validation = useMemo((): ValidationResult => {
    if (!instrument) {
      return { issues: [], errors: {}, warnings: {}, canSubmit: false };
    }
    return validateTicket({
      instrument,
      quote,
      marketStatus,
      side,
      orderMode,
      volume,
      price,
      stopLoss,
      takeProfit,
      leverage: accountLeverage,
      // The platform wallet does not fund a broker order, so its free margin
      // cannot warn about one — the broker's own margin call is the only one
      // that counts (web: `overBudget = !toBroker && …`).
      balance: venue ? null : balance,
    });
  }, [
    instrument,
    quote,
    marketStatus,
    side,
    orderMode,
    volume,
    price,
    stopLoss,
    takeProfit,
    accountLeverage,
    balance,
    venue,
  ]);

  const entryPrice = useMemo(
    () => (instrument ? referencePrice(side, orderMode, quote, price) : null),
    [instrument, side, orderMode, quote, price],
  );

  const margin = useMemo(
    () => (instrument ? estimateMargin(instrument, volume, entryPrice, accountLeverage) : null),
    [instrument, volume, entryPrice, accountLeverage],
  );

  const slOutcome = useMemo(
    () => (stopLoss ? projectedOutcome({ side, entry: entryPrice, target: stopLoss, volume }) : null),
    [stopLoss, side, entryPrice, volume],
  );

  const tpOutcome = useMemo(
    () => (takeProfit ? projectedOutcome({ side, entry: entryPrice, target: takeProfit, volume }) : null),
    [takeProfit, side, entryPrice, volume],
  );

  /** BUY and SELL are live only when the destination is settled. */
  const destinationReady = !brokerLost && (!toBroker || (brokerSelectable && !!pickedRoute));
  const canSend = validation.canSubmit && destinationReady;

  // ── Submission ────────────────────────────────────────────────────
  const submit = useCallback(async (submitSide: OrderSide = side) => {
    if (!instrument || !accountId) return;

    // The buttons are disabled in both cases below; these guard the handler
    // itself, so no path can send an order whose destination is unsettled.
    if (brokerLost) {
      setSubmitError(
        `${brokerLost} is no longer available for this order — confirm you want it on your platform account.`,
      );
      return;
    }
    // Refused rather than fallen through to the platform wallet: a trade
    // quietly changing hands is the bug this picker exists to kill, in
    // either direction.
    if (toBroker && (!brokerSelectable || !pickedRoute)) {
      const name = pickedRoute?.name ?? brokerPick?.name ?? 'your broker';
      setSubmitError(
        symbolAtBroker === 'checking'
          ? `Still checking whether ${name} lists ${instrument.symbol}.`
          : `${name} doesn't list ${instrument.symbol}. Choose the platform wallet, or a symbol your broker carries.`,
      );
      return;
    }

    setSubmitError(null);

    // The request is assembled from the RAW string state. No rounding,
    // no substitution, no normalisation on this path.
    const request: PlaceOrderRequest = {
      accountId,
      symbol: instrument.symbol,
      side: submitSide,
      orderMode,
      quantity: volume,
      idempotencyKey: uniqueId('ord'),
      ...(orderMode === ORDER_MODE.LIMIT && price !== '' ? { price } : {}),
      ...(stopLoss !== '' ? { stopLoss } : {}),
      ...(takeProfit !== '' ? { takeProfit } : {}),
      leverage: accountLeverage,
      // Only when a broker was chosen, and always NAMING it: sent without a
      // code, the server would re-pick "the first eligible connection" from
      // a list ordered differently from the one this screen showed. The
      // serialiser drops a platform order's destination entirely, so its
      // payload is byte-for-byte what it always was.
      ...(venue ? { destination: ORDER_DESTINATION.BROKER, broker: venue.broker } : {}),
    };

    try {
      const order = await place(request);
      // Take the server's word for what happened rather than assuming a
      // fill; the refetch is what makes the position appear.
      void refetchPositions(accountId, { silent: true });
      // Closing is safe now: the toast host sits above the navigator and
      // states what the server actually said once this screen is gone.
      showToast(describeOrder(order, venue?.name));
      navigation.goBack();
    } catch (error) {
      setSubmitError(isNormalisedError(error) ? orderErrorMessage(error) : 'Unable to place order. Please try again.');
    }
  }, [
    instrument,
    accountId,
    side,
    orderMode,
    volume,
    price,
    stopLoss,
    takeProfit,
    accountLeverage,
    brokerLost,
    toBroker,
    brokerSelectable,
    pickedRoute,
    brokerPick,
    symbolAtBroker,
    venue,
    place,
    refetchPositions,
    showToast,
    navigation,
  ]);

  /**
   * BUY or SELL sends the order. There is no sheet after it.
   *
   * This screen IS the confirmation: the symbol, the size, both live
   * prices, the margin estimate, any stop or target and WHERE the order
   * executes are all on it already. Re-listing them in a sheet asked the
   * trader to check the same numbers twice and taught them to dismiss the
   * second copy without reading it — which is worse than not asking.
   *
   * What actually protects them is downstream and unchanged: the buttons
   * are disabled until the ticket is valid and the destination settled, the
   * request carries an idempotency key, and the toast repeats whatever the
   * server said, including a rejection and its reason.
   */
  const handleSideTap = useCallback(
    (nextSide: OrderSide) => {
      setSide(nextSide);
      if (!canSend) return;
      void submit(nextSide);
    },
    [canSend, submit],
  );

  if (!instrument) {
    return (
      <Screen>
        <Header
          title={symbol}
          left={
            <IconButton onPress={navigation.goBack} accessibilityLabel="Close">
              <AppText variant="heading" tone="secondary">
                ×
              </AppText>
            </IconButton>
          }
        />
        <View style={styles.centered}>
          <AppText tone="tertiary">Loading instrument…</AppText>
        </View>
      </Screen>
    );
  }

  const precision = instrument.pricePrecision;
  const bid = quote?.bid ?? null;
  const ask = quote?.ask ?? null;
  const setBy = venue ? `Set by ${venue.name}` : null;

  return (
    <Screen edges={['top', 'bottom']}>
      <Header
        title={instrument.symbol}
        subtitle={instrument.name}
        left={
          <IconButton onPress={navigation.goBack} accessibilityLabel="Close">
            <AppText variant="heading" tone="secondary">
              ×
            </AppText>
          </IconButton>
        }
      />

      {validation.errors.market ? <Banner message={validation.errors.market} tone="danger" /> : null}
      {validation.warnings.market ? <Banner message={validation.warnings.market} /> : null}
      {submitError ? <Banner message={submitError} tone="danger" /> : null}

      <KeyboardAvoider style={styles.flex}>
        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {/* Live book, so the trader sees what they are dealing against */}
          <View style={[styles.bookRow, { backgroundColor: colors.surfaceAlt }]}>
            <View style={styles.bookCell}>
              <AppText variant="micro" tone="tertiary" uppercase>
                Bid
              </AppText>
              <AppText variant="heading" tone="up" numeric>
                {formatPrice(bid, precision)}
              </AppText>
            </View>
            <View style={styles.bookCell}>
              <AppText variant="micro" tone="tertiary" uppercase>
                Spread
              </AppText>
              <AppText variant="label" tone="secondary" numeric>
                {bid && ask
                  ? ((Number(ask) - Number(bid)) * 10 ** precision).toFixed(1)
                  : EMPTY}
              </AppText>
            </View>
            <View style={[styles.bookCell, styles.bookCellRight]}>
              <AppText variant="micro" tone="tertiary" uppercase>
                Ask
              </AppText>
              <AppText variant="heading" tone="down" numeric>
                {formatPrice(ask, precision)}
              </AppText>
            </View>
          </View>

          <Segmented options={MODE_OPTIONS} value={orderMode} onChange={switchMode} />

          {/* ── Where this order executes ───────────────────────────── */}
          {routing.routes.length > 0 && brokerRoute ? (
            <View style={styles.destination}>
              <ExecuteOnField
                routes={routing.routes}
                current={brokerRoute}
                toBroker={toBroker}
                demo={demo}
                symbolAtBroker={symbolAtBroker}
                symbol={instrument.symbol}
                onPlatform={choosePlatform}
                onBroker={chooseBroker}
              />
              {symbolAtBroker === 'missing' ? (
                <AppText variant="caption" tone="tertiary">
                  {brokerRoute.name} doesn&apos;t list {instrument.symbol}, so this symbol can only
                  be traded on the platform.
                </AppText>
              ) : null}
              {/* The whole point of the picker: say plainly whose money moves. */}
              {venue ? (
                <View
                  style={[
                    styles.notice,
                    { backgroundColor: colors.warningSoft, borderColor: colors.warning },
                  ]}
                >
                  <AppText variant="caption">
                    <AppText variant="caption" weight="700">
                      Real order on your {venue.name} account.
                    </AppText>{' '}
                    Its balance, leverage, margin and charges apply — your platform wallet is not
                    debited and no platform position is created.
                    {demo ? ' This is not practice money: your demo balance is not used.' : ''}
                  </AppText>
                </View>
              ) : null}
            </View>
          ) : null}

          {/* A connection for this market exists but cannot take orders —
              usually an expired token. Say so and link the fix, instead of
              quietly dropping the whole picker. */}
          {routing.routes.length === 0 && routing.stale ? (
            <View
              style={[
                styles.notice,
                { backgroundColor: colors.warningSoft, borderColor: colors.warning },
              ]}
            >
              <AppText variant="caption">
                <AppText variant="caption" weight="700">
                  {routing.stale.name} needs reconnecting
                </AppText>
                {routing.stale.status === 'EXPIRED' || routing.stale.status === 'INVALID'
                  ? ' — its access token is no longer valid. Many brokers expire these daily.'
                  : '.'}{' '}
                Until then this order can only go to your platform account.
              </AppText>
              <Button
                label={`Reconnect ${routing.stale.name}`}
                variant="secondary"
                size="sm"
                onPress={() => reconnect(routing.stale?.broker ?? '')}
              />
            </View>
          ) : null}

          {routing.routes.length === 0 && !routing.stale && brokerNote ? (
            <View style={styles.destination}>
              <AppText variant="micro" tone="tertiary" uppercase>
                Execute on
              </AppText>
              <AppText variant="caption" tone="tertiary">
                {brokerNote}
              </AppText>
            </View>
          ) : null}

          <Stepper
            label="Volume"
            value={volume}
            step={instrument.lotSize}
            min={instrument.minOrderSize}
            max={instrument.maxOrderSize}
            onChange={setVolume}
            error={validation.errors.volume ?? null}
            hint={`Min ${instrument.minOrderSize} · Step ${instrument.lotSize}`}
          />

          {orderMode === ORDER_MODE.LIMIT ? (
            <NumericField
              label="Price"
              value={price}
              onChange={setPrice}
              placeholder={formatPrice(entryPrice, precision)}
              error={validation.errors.price ?? null}
              hint={validation.warnings.price ?? `Tick ${instrument.tickSize}`}
            />
          ) : null}

          {stopsAllowed ? (
            <>
              <SectionTitle>Protection</SectionTitle>

              <View style={styles.protectionRow}>
                <View style={styles.flex}>
                  <NumericField
                    label="Stop loss"
                    value={stopLoss}
                    onChange={setStopLoss}
                    placeholder="Optional"
                    error={validation.errors.stopLoss ?? null}
                    hint={
                      slOutcome !== null
                        ? `${formatSignedMoney(slOutcome, currency)} at stop`
                        : undefined
                    }
                  />
                </View>
                <View style={styles.flex}>
                  <NumericField
                    label="Take profit"
                    value={takeProfit}
                    onChange={setTakeProfit}
                    placeholder="Optional"
                    error={validation.errors.takeProfit ?? null}
                    hint={
                      tpOutcome !== null
                        ? `${formatSignedMoney(tpOutcome, currency)} at target`
                        : undefined
                    }
                  />
                </View>
              </View>
            </>
          ) : venue ? (
            <AppText variant="caption" tone="tertiary">
              {venue.name} cannot attach a stop loss or a target to an order placed from here.
              Place the order, then set them in your {venue.name} account.
            </AppText>
          ) : null}

          <SectionTitle>Order summary</SectionTitle>

          {/* On a broker order the leverage, margin and charges are all the
              BROKER's, not this platform's. A platform estimate there would
              be a plausible-looking figure that governs nothing. */}
          <View style={[styles.summary, { borderColor: colors.border }]}>
            <ValueRow label="Leverage" value={setBy ?? `1:${accountLeverage}`} dense />
            <ValueRow
              label={setBy ? 'Margin' : 'Estimated margin'}
              value={setBy ?? (margin !== null ? formatMoney(margin, currency) : EMPTY)}
              dense
            />
            {setBy ? (
              <ValueRow label="Charges" value={setBy} dense />
            ) : (
              <ValueRow
                label="Free margin"
                value={balance ? formatMoney(balance.freeMargin, currency) : EMPTY}
                dense
                valueTone={validation.warnings.margin ? 'warning' : 'default'}
              />
            )}
            <Divider />
            <ValueRow
              label={orderMode === ORDER_MODE.MARKET ? 'Est. entry' : 'Requested price'}
              value={formatPrice(entryPrice, precision)}
              dense
            />
          </View>

          {validation.warnings.margin ? <Banner message={validation.warnings.margin} /> : null}

          {/* The destination was taken away — acknowledge before trading. */}
          {brokerLost ? (
            <View
              style={[
                styles.notice,
                { backgroundColor: colors.warningSoft, borderColor: colors.warning },
              ]}
            >
              <AppText variant="caption">
                <AppText variant="caption" weight="700">
                  {brokerLost} is no longer available for this order.
                </AppText>{' '}
                It would now go to your{' '}
                <AppText variant="caption" weight="700">
                  platform account
                </AppText>{' '}
                instead, using your platform balance and margin.
              </AppText>
              <Button
                label="Continue on my platform account"
                variant="secondary"
                size="sm"
                onPress={() => setBrokerLost(null)}
              />
            </View>
          ) : null}

          <AppText variant="micro" tone="tertiary" style={styles.disclaimer}>
            {venue
              ? `Entry is an estimate. ${venue.name} confirms the final figures on execution.`
              : 'Margin and entry are estimates. Your broker confirms the final figures on execution.'}
          </AppText>
        </ScrollView>

        {/* The action bar stays pinned — the two buttons a trader reaches
            for must never be behind the keyboard or below the fold. */}
        <View style={[styles.actions, { borderTopColor: colors.border, backgroundColor: colors.surface }]}>
          <SideButton
            side={ORDER_SIDE.SELL}
            price={formatPrice(bid, precision)}
            caption={venue ? `Bid · ${venue.name}` : 'Bid'}
            onPress={() => handleSideTap(ORDER_SIDE.SELL)}
            disabled={!canSend || submitting}
          />
          <SideButton
            side={ORDER_SIDE.BUY}
            price={formatPrice(ask, precision)}
            caption={venue ? `Ask · ${venue.name}` : 'Ask'}
            onPress={() => handleSideTap(ORDER_SIDE.BUY)}
            disabled={!canSend || submitting}
          />
        </View>
      </KeyboardAvoider>

    </Screen>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  content: { padding: spacing.lg, gap: spacing.lg, paddingBottom: spacing.xxl },
  bookRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 6,
    paddingVertical: spacing.lg,
    paddingHorizontal: spacing.lg,
  },
  bookCell: { flex: 1, gap: 2 },
  bookCellRight: { alignItems: 'flex-end' },
  destination: { gap: spacing.sm },
  notice: {
    gap: spacing.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  protectionRow: { flexDirection: 'row', gap: spacing.lg },
  summary: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 6,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  disclaimer: { textAlign: 'center', paddingHorizontal: spacing.lg },
  actions: {
    flexDirection: 'row',
    gap: spacing.md,
    padding: spacing.lg,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
