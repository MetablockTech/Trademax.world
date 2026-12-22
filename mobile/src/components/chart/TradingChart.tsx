import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { InteractionManager, StyleSheet, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';

import { instrumentsApi } from '@/api/instruments.api';
import { adaptCandleEvent, foldTick, mergeServerCandle, prepareSeries } from '@/charts/candleAggregator';
import { buildChartHtml, type ChartCommand, type ChartMessage } from '@/charts/chartRuntime';
import { getIndicator, type IndicatorInstance } from '@/charts/indicators';
import { getTimeframe, type TimeframeId } from '@/constants/timeframes';
import { useTheme } from '@/hooks/useTheme';
import type { Candle, Instrument, Quote } from '@/types/market';
import { toNumberOrNull } from '@/utils/decimal';
import { logger } from '@/utils/logger';
import { throttle } from '@/utils/scheduling';
import { subscribeCandles, subscribeSymbol } from '@/websocket/marketData';
import { quoteBook } from '@/websocket/quoteBook';

export interface CrosshairData {
  time: number;
  price: number | null;
  candle: Candle | null;
}

export interface TradingChartHandle {
  scrollToRealtime: () => void;
  fitContent: () => void;
}

interface Props {
  instrument: Instrument;
  timeframe: TimeframeId;
  chartType: 'candlestick' | 'line' | 'area';
  showVolume: boolean;
  indicators: IndicatorInstance[];
  showBidAskLines?: boolean;
  onCrosshair?: (data: CrosshairData | null) => void;
  onFollowingChange?: (following: boolean) => void;
  onLoadingChange?: (loading: boolean) => void;
}

/** Price lines repaint at most once a second — they are chrome, not data. */
const PRICE_LINE_THROTTLE_MS = 1000;

/**
 * The chart surface.
 *
 * This component owns the data pipeline; the WebView owns rendering. The
 * division of labour is what keeps both responsive:
 *
 *   - history is fetched once per symbol/timeframe and pushed with setData
 *   - every subsequent change is ONE candle through updateCandle
 *   - indicator history is computed off the interaction frame
 *   - indicator ticks are O(1) per indicator
 *
 * Nothing here ever re-sends the full series because a price moved.
 */
export const TradingChart = forwardRef<TradingChartHandle, Props>(function TradingChart(
  {
    instrument,
    timeframe,
    chartType,
    showVolume,
    indicators,
    showBidAskLines = true,
    onCrosshair,
    onFollowingChange,
    onLoadingChange,
  },
  ref,
) {
  const theme = useTheme();
  const webViewRef = useRef<WebView>(null);

  const [ready, setReady] = useState(false);
  const candlesRef = useRef<Candle[]>([]);
  /** Indicator carry-over state, keyed by instance. */
  const indicatorStateRef = useRef<Record<string, unknown>>({});
  const followingRef = useRef(true);

  const tf = getTimeframe(timeframe);

  // Precision drives both the price axis and the crosshair label.
  const config = useMemo(
    () => ({
      chartType,
      showVolume,
      precision: instrument.pricePrecision,
      minMove: 1 / 10 ** instrument.pricePrecision,
      colors: theme.colors,
    }),
    // The HTML is built ONCE per symbol; later changes go through commands
    // so the WebView is never remounted (which would clear the viewport).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [instrument.symbol],
  );

  const html = useMemo(() => buildChartHtml(config), [config]);

  const send = useCallback((command: ChartCommand): void => {
    // Double-encoded: the inner JSON is the payload, the outer encoding
    // makes it a safe JS string literal to embed in the injected call.
    const payload = JSON.stringify(JSON.stringify(command));
    // The trailing `true;` stops iOS warning about a non-primitive result.
    webViewRef.current?.injectJavaScript(`window.__chartHandle(${payload}); true;`);
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      scrollToRealtime: () => send({ type: 'scrollToRealtime' }),
      fitContent: () => send({ type: 'fitContent' }),
    }),
    [send],
  );

  // ── History ───────────────────────────────────────────────────────
  useEffect(() => {
    if (!ready) return undefined;

    let cancelled = false;
    onLoadingChange?.(true);

    const load = async (): Promise<void> => {
      try {
        const raw = await instrumentsApi.candles(instrument.symbol, timeframe);
        if (cancelled) return;

        const series = prepareSeries(raw, timeframe);
        candlesRef.current = series;
        send({ type: 'setData', candles: series });

        // Indicators are the expensive part of a timeframe switch, so they
        // are computed AFTER the chart has painted and the gesture that
        // triggered the switch has settled. The trader sees price
        // immediately; the overlays arrive a frame later.
        InteractionManager.runAfterInteractions(() => {
          if (cancelled) return;
          computeIndicators(series);
        });
      } catch (error) {
        logger.warn('[chart] failed to load candles', error);
      } finally {
        if (!cancelled) onLoadingChange?.(false);
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, instrument.symbol, timeframe]);

  // ── Indicators ────────────────────────────────────────────────────
  const computeIndicators = useCallback(
    (series: readonly Candle[]) => {
      const active = indicators.filter((i) => i.enabled);
      const payload = active.map((instance) => {
        const definition = getIndicator(instance.id);
        const result = definition.compute(series, instance.params);
        indicatorStateRef.current[instance.instanceId] = result.state;
        return {
          instanceId: instance.instanceId,
          pane: definition.pane,
          series: result.series,
        };
      });

      // Drop carry-over state for indicators that were removed.
      const live = new Set(active.map((i) => i.instanceId));
      for (const key of Object.keys(indicatorStateRef.current)) {
        if (!live.has(key)) delete indicatorStateRef.current[key];
      }

      send({ type: 'setIndicators', indicators: payload });
    },
    [indicators, send],
  );

  useEffect(() => {
    if (!ready || candlesRef.current.length === 0) return;
    // Adding or reconfiguring an indicator is a full recompute, deferred
    // so the sheet's dismissal animation stays smooth.
    const task = InteractionManager.runAfterInteractions(() => {
      computeIndicators(candlesRef.current);
    });
    return () => task.cancel();
  }, [ready, computeIndicators]);

  /** Steps every indicator by one candle. Runs on the tick path. */
  const stepIndicators = useCallback(
    (candle: Candle) => {
      const active = indicators.filter((i) => i.enabled);
      if (active.length === 0) return;

      const values: { instanceId: string; key: string; time: number; value: number | null }[] = [];

      for (const instance of active) {
        const definition = getIndicator(instance.id);
        const carried = indicatorStateRef.current[instance.instanceId];
        if (carried === undefined) continue;

        const stepped = definition.update(carried, candle, instance.params);
        indicatorStateRef.current[instance.instanceId] = stepped.state;

        for (const [key, value] of Object.entries(stepped.values)) {
          values.push({ instanceId: instance.instanceId, key, time: candle.time, value });
        }
      }

      if (values.length > 0) send({ type: 'updateIndicators', values });
    },
    [indicators, send],
  );

  // ── Live candle from ticks ────────────────────────────────────────
  useEffect(() => {
    if (!ready) return undefined;

    const symbol = instrument.symbol;
    const releaseSymbol = subscribeSymbol(symbol);

    const pushCandle = (candle: Candle, isNew: boolean): void => {
      const series = candlesRef.current;
      if (isNew) {
        candlesRef.current = [...series, candle];
      } else if (series.length > 0) {
        const next = [...series];
        next[next.length - 1] = candle;
        candlesRef.current = next;
      } else {
        candlesRef.current = [candle];
      }

      send({ type: 'updateCandle', candle });
      // An indicator advances only when a BAR closes, not on every tick
      // inside it — otherwise a 20-period SMA would be re-stepped dozens
      // of times for the same bar and drift away from its true value.
      if (isNew) stepIndicators(candle);
    };

    const onQuoteChange = (): void => {
      const quote = quoteBook.getQuote(symbol);
      const price = toNumberOrNull(quote?.last ?? quote?.bid ?? null);
      if (price === null || !quote) return;

      const current = candlesRef.current[candlesRef.current.length - 1] ?? null;
      const folded = foldTick(current, price, quote.ts || Date.now(), tf.ms);
      pushCandle(folded.candle, folded.isNewBucket);
    };

    const releaseQuote = quoteBook.subscribe(symbol, onQuoteChange);

    // The server's own candle is authoritative and overwrites the locally
    // folded bar whenever it arrives.
    const releaseCandles = subscribeCandles(symbol, tf.apiValue, (event) => {
      const candle = adaptCandleEvent(event);
      if (!candle) return;
      const merged = mergeServerCandle(candlesRef.current, candle);
      candlesRef.current = merged.series;
      send({ type: 'updateCandle', candle });
      if (merged.appended) stepIndicators(candle);
    });

    return () => {
      releaseQuote();
      releaseCandles();
      releaseSymbol();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, instrument.symbol, timeframe, stepIndicators]);

  // ── Bid / ask lines ───────────────────────────────────────────────
  useEffect(() => {
    if (!ready || !showBidAskLines) return undefined;

    const symbol = instrument.symbol;
    const apply = throttle((quote: Quote | null) => {
      send({
        type: 'setPriceLines',
        bid: toNumberOrNull(quote?.bid ?? null),
        ask: toNumberOrNull(quote?.ask ?? null),
        last: toNumberOrNull(quote?.last ?? null),
      });
    }, PRICE_LINE_THROTTLE_MS);

    apply(quoteBook.getQuote(symbol));
    const release = quoteBook.subscribe(symbol, () => apply(quoteBook.getQuote(symbol)));

    return () => {
      apply.cancel();
      release();
    };
  }, [ready, showBidAskLines, instrument.symbol, send]);

  // ── Config changes ────────────────────────────────────────────────
  useEffect(() => {
    if (!ready) return;
    send({ type: 'setChartType', chartType });
  }, [ready, chartType, send]);

  useEffect(() => {
    if (!ready) return;
    send({ type: 'setVolume', visible: showVolume });
  }, [ready, showVolume, send]);

  useEffect(() => {
    if (!ready) return;
    send({
      type: 'setTheme',
      colors: theme.colors,
      precision: instrument.pricePrecision,
      minMove: 1 / 10 ** instrument.pricePrecision,
    });
  }, [ready, theme.colors, instrument.pricePrecision, send]);

  // ── Bridge ────────────────────────────────────────────────────────
  const onMessage = useCallback(
    (event: WebViewMessageEvent) => {
      let message: ChartMessage;
      try {
        message = JSON.parse(event.nativeEvent.data) as ChartMessage;
      } catch {
        return;
      }

      switch (message.type) {
        case 'ready':
          setReady(true);
          break;

        case 'crosshair':
          onCrosshair?.({
            time: message.time ?? 0,
            price: message.price,
            candle: (message.candle as Candle | null) ?? null,
          });
          break;

        case 'crosshairEnd':
          onCrosshair?.(null);
          break;

        case 'visibleRangeChanged':
          if (followingRef.current !== message.following) {
            followingRef.current = message.following;
            onFollowingChange?.(message.following);
          }
          break;

        case 'needMoreHistory':
          // Deeper history paging would load here; the initial window is
          // already generous, so this is a hook rather than a fetch.
          break;

        case 'error':
          logger.warn(`[chart] ${message.message}`);
          break;

        default:
          break;
      }
    },
    [onCrosshair, onFollowingChange],
  );

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.surface }]}>
      <WebView
        ref={webViewRef}
        source={{ html }}
        style={styles.webview}
        originWhitelist={['*']}
        javaScriptEnabled
        domStorageEnabled={false}
        // The chart is a self-contained local document. The inline source
        // loads as about:blank, which is allowed; anything else is an
        // attempted navigation and is refused, so the WebView can never
        // be steered to a remote page.
        onShouldStartLoadWithRequest={(request) =>
          request.url.startsWith('about:') || request.url.startsWith('data:')
        }
        allowFileAccess={false}
        mixedContentMode="never"
        scrollEnabled={false}
        bounces={false}
        overScrollMode="never"
        showsHorizontalScrollIndicator={false}
        showsVerticalScrollIndicator={false}
        androidLayerType="hardware"
        onMessage={onMessage}
        // Keeps the WebView alive across navigation so returning to the
        // chart does not rebuild and re-fetch it.
        cacheEnabled={false}
      />
    </View>
  );
});

const styles = StyleSheet.create({
  container: { flex: 1, overflow: 'hidden' },
  webview: { flex: 1, backgroundColor: 'transparent' },
});
