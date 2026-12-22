import type { ThemeColors } from '@/constants/theme';

import { CHART_LIBRARY_SOURCE } from './vendor/chartLibrary';

/**
 * The chart's in-WebView runtime.
 *
 * The chart lives in a WebView rather than in React Native views for two
 * reasons. It renders to canvas, so a thousand candles cost one draw call
 * instead of a thousand native views. And it runs in its OWN JavaScript
 * context, so panning, zooming and redrawing never contend with the RN JS
 * thread that is simultaneously handling ticks, navigation and the order
 * panel.
 *
 * ── THE VIEWPORT RULE (spec 5) ────────────────────────────────────────
 * The single most important behaviour here: a new price must never move
 * what the trader is looking at.
 *
 * The controller tracks whether the viewport is pinned to the right edge.
 * If it is, new bars scroll into view and the chart follows the market.
 * The moment the trader pans back to look at yesterday, `following` goes
 * false and STAYS false — incoming ticks update the data silently, out of
 * view, and the visible range is left exactly where they put it.
 *
 * This is why every update goes through `series.update()` and never
 * `series.setData()`. `setData` resets the visible range, which is
 * precisely the jump-back the spec forbids: a trader measuring a level
 * from three days ago would be thrown to the right edge on every tick.
 * ──────────────────────────────────────────────────────────────────────
 */

export interface ChartInitPayload {
  chartType: 'candlestick' | 'line' | 'area';
  showVolume: boolean;
  precision: number;
  minMove: number;
  colors: ThemeColors;
}

/** Messages RN -> WebView. */
export type ChartCommand =
  | { type: 'setData'; candles: unknown[] }
  | { type: 'updateCandle'; candle: unknown }
  | { type: 'setChartType'; chartType: ChartInitPayload['chartType'] }
  | { type: 'setVolume'; visible: boolean }
  | { type: 'setPriceLines'; bid: number | null; ask: number | null; last: number | null }
  | { type: 'setIndicators'; indicators: unknown[] }
  | { type: 'updateIndicators'; values: unknown[] }
  | { type: 'setTheme'; colors: ThemeColors; precision: number; minMove: number }
  | { type: 'scrollToRealtime' }
  | { type: 'fitContent' };

/** Messages WebView -> RN. */
export type ChartMessage =
  | { type: 'ready' }
  | { type: 'crosshair'; time: number | null; price: number | null; candle: unknown | null }
  | { type: 'crosshairEnd' }
  | { type: 'visibleRangeChanged'; following: boolean }
  | { type: 'needMoreHistory'; oldestTime: number }
  | { type: 'error'; message: string };

const controllerScript = String.raw`
(function () {
  'use strict';

  var LWC = window.LightweightCharts;
  var container = document.getElementById('chart');
  var post = function (message) {
    if (window.ReactNativeWebView) {
      window.ReactNativeWebView.postMessage(JSON.stringify(message));
    }
  };

  if (!LWC) {
    post({ type: 'error', message: 'chart library unavailable' });
    return;
  }

  var state = {
    chart: null,
    mainSeries: null,
    volumeSeries: null,
    indicatorSeries: {},
    priceLines: { bid: null, ask: null },
    candles: [],
    config: null,
    // Pinned to the right edge? Starts true so the chart opens on the
    // live market, then follows whatever the trader does.
    following: true,
    suppressRangeEvents: false,
    crosshairActive: false
  };

  function buildOptions(colors, precision, minMove) {
    return {
      layout: {
        background: { type: 'solid', color: colors.surface },
        textColor: colors.chartText,
        fontSize: 10,
        fontFamily: '-apple-system, Roboto, sans-serif'
      },
      grid: {
        vertLines: { color: colors.chartGrid },
        horzLines: { color: colors.chartGrid }
      },
      rightPriceScale: {
        borderColor: colors.border,
        scaleMargins: { top: 0.08, bottom: 0.08 }
      },
      timeScale: {
        borderColor: colors.border,
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 4,
        barSpacing: 7,
        minBarSpacing: 0.5,
        // Keeps a margin at the right edge so the newest candle is never
        // flush against the price axis.
        fixLeftEdge: false,
        lockVisibleTimeRangeOnResize: true
      },
      crosshair: {
        mode: LWC.CrosshairMode.Normal,
        vertLine: {
          color: colors.textTertiary,
          width: 1,
          style: LWC.LineStyle.Dashed,
          labelBackgroundColor: colors.text
        },
        horzLine: {
          color: colors.textTertiary,
          width: 1,
          style: LWC.LineStyle.Dashed,
          labelBackgroundColor: colors.text
        }
      },
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: false
      },
      handleScale: {
        mouseWheel: true,
        pinch: true,
        axisPressedMouseMove: { time: true, price: true }
      },
      localization: {
        priceFormatter: function (price) { return price.toFixed(precision); }
      }
    };
  }

  function priceFormat(precision, minMove) {
    return { type: 'price', precision: precision, minMove: minMove };
  }

  function createMainSeries(type, colors, precision, minMove) {
    var format = priceFormat(precision, minMove);
    if (type === 'line') {
      return state.chart.addLineSeries({
        color: colors.accent,
        lineWidth: 2,
        priceFormat: format,
        lastValueVisible: true,
        priceLineVisible: true,
        priceLineColor: colors.accent,
        priceLineStyle: LWC.LineStyle.Dotted
      });
    }
    if (type === 'area') {
      return state.chart.addAreaSeries({
        lineColor: colors.accent,
        topColor: colors.accent + '44',
        bottomColor: colors.accent + '05',
        lineWidth: 2,
        priceFormat: format,
        priceLineVisible: true,
        priceLineColor: colors.accent,
        priceLineStyle: LWC.LineStyle.Dotted
      });
    }
    return state.chart.addCandlestickSeries({
      upColor: colors.up,
      downColor: colors.down,
      borderUpColor: colors.up,
      borderDownColor: colors.down,
      wickUpColor: colors.up,
      wickDownColor: colors.down,
      priceFormat: format,
      priceLineVisible: true,
      priceLineColor: colors.textTertiary,
      priceLineStyle: LWC.LineStyle.Dotted
    });
  }

  function toSeriesPoint(candle) {
    if (state.config.chartType === 'candlestick') return candle;
    return { time: candle.time, value: candle.close };
  }

  function toVolumePoint(candle, colors) {
    return {
      time: candle.time,
      value: candle.volume,
      color: candle.close >= candle.open ? colors.up + '55' : colors.down + '55'
    };
  }

  function init(config) {
    state.config = config;
    var colors = config.colors;

    state.chart = LWC.createChart(container, buildOptions(colors, config.precision, config.minMove));
    state.mainSeries = createMainSeries(config.chartType, colors, config.precision, config.minMove);

    if (config.showVolume) addVolume(colors);

    // Track the viewport. This handler is what makes the chart stop
    // following once the trader scrolls away from the live edge.
    state.chart.timeScale().subscribeVisibleLogicalRangeChange(function (range) {
      if (!range || state.suppressRangeEvents) return;

      var barsAfter = state.chart.timeScale().scrollPosition();
      // scrollPosition() is 0 at the right edge and negative once panned
      // back. A small tolerance keeps a half-bar of drift from unpinning.
      var atEdge = barsAfter >= -1.5;

      if (atEdge !== state.following) {
        state.following = atEdge;
        post({ type: 'visibleRangeChanged', following: atEdge });
      }

      // Ask for more history when the trader nears the left end.
      if (range.from < 8 && state.candles.length > 0) {
        post({ type: 'needMoreHistory', oldestTime: state.candles[0].time });
      }
    });

    state.chart.subscribeCrosshairMove(function (param) {
      if (!param || !param.time || !param.point) {
        if (state.crosshairActive) {
          state.crosshairActive = false;
          post({ type: 'crosshairEnd' });
        }
        return;
      }
      state.crosshairActive = true;
      var candle = param.seriesData ? param.seriesData.get(state.mainSeries) : null;
      var price = state.mainSeries.coordinateToPrice(param.point.y);
      post({
        type: 'crosshair',
        time: param.time,
        price: price === null || price === undefined ? null : price,
        candle: candle || null
      });
    });

    window.addEventListener('resize', function () {
      state.chart.applyOptions({ width: container.clientWidth, height: container.clientHeight });
    });

    post({ type: 'ready' });
  }

  function addVolume(colors) {
    state.volumeSeries = state.chart.addHistogramSeries({
      priceFormat: { type: 'volume' },
      priceScaleId: 'volume',
      lastValueVisible: false,
      priceLineVisible: false
    });
    // Volume occupies the bottom fifth without its own axis, so price
    // keeps the full height it needs to stay readable.
    state.chart.priceScale('volume').applyOptions({
      scaleMargins: { top: 0.82, bottom: 0 },
      visible: false
    });
  }

  // -- Data ------------------------------------------------------------

  function setData(candles) {
    state.candles = candles;
    var colors = state.config.colors;

    // setData resets the viewport, so range events are muted across it and
    // the follow flag is restored afterwards. This runs only on a symbol
    // or timeframe CHANGE, never on a tick.
    state.suppressRangeEvents = true;

    state.mainSeries.setData(candles.map(toSeriesPoint));
    if (state.volumeSeries) {
      state.volumeSeries.setData(candles.map(function (c) { return toVolumePoint(c, colors); }));
    }

    state.chart.timeScale().scrollToRealTime();
    state.following = true;

    setTimeout(function () {
      state.suppressRangeEvents = false;
      post({ type: 'visibleRangeChanged', following: true });
    }, 60);
  }

  /**
   * The hot path. One candle in, one in-place draw out.
   *
   * series.update() edits the last bar or appends a new one WITHOUT
   * touching the visible range. Nothing here calls scrollToRealTime unless
   * the trader is already at the live edge.
   */
  function updateCandle(candle) {
    if (!state.mainSeries) return;

    var last = state.candles[state.candles.length - 1];
    if (!last || candle.time > last.time) {
      state.candles.push(candle);
      // Cap retained history so a long session cannot grow without bound.
      if (state.candles.length > 5000) state.candles.shift();
    } else if (candle.time === last.time) {
      state.candles[state.candles.length - 1] = candle;
    } else {
      return; // stale bucket, already superseded
    }

    state.mainSeries.update(toSeriesPoint(candle));
    if (state.volumeSeries) {
      state.volumeSeries.update(toVolumePoint(candle, state.config.colors));
    }

    // THE RULE: follow the market only if the trader was already there.
    if (state.following) {
      state.chart.timeScale().scrollToRealTime();
    }
  }

  function setPriceLines(bid, ask, last) {
    var colors = state.config.colors;
    if (!state.mainSeries) return;

    if (state.priceLines.bid) {
      state.mainSeries.removePriceLine(state.priceLines.bid);
      state.priceLines.bid = null;
    }
    if (state.priceLines.ask) {
      state.mainSeries.removePriceLine(state.priceLines.ask);
      state.priceLines.ask = null;
    }

    if (typeof bid === 'number') {
      state.priceLines.bid = state.mainSeries.createPriceLine({
        price: bid,
        color: colors.up,
        lineWidth: 1,
        lineStyle: LWC.LineStyle.Solid,
        axisLabelVisible: true,
        title: 'Bid'
      });
    }
    if (typeof ask === 'number') {
      state.priceLines.ask = state.mainSeries.createPriceLine({
        price: ask,
        color: colors.down,
        lineWidth: 1,
        lineStyle: LWC.LineStyle.Solid,
        axisLabelVisible: true,
        title: 'Ask'
      });
    }
  }

  // -- Indicators ------------------------------------------------------

  function setIndicators(indicators) {
    // Drop series that are gone.
    Object.keys(state.indicatorSeries).forEach(function (key) {
      var stillWanted = indicators.some(function (ind) {
        return ind.series.some(function (s) { return ind.instanceId + ':' + s.key === key; });
      });
      if (!stillWanted) {
        state.chart.removeSeries(state.indicatorSeries[key]);
        delete state.indicatorSeries[key];
      }
    });

    indicators.forEach(function (indicator) {
      indicator.series.forEach(function (definition) {
        var key = indicator.instanceId + ':' + definition.key;
        var series = state.indicatorSeries[key];

        if (!series) {
          if (definition.style === 'histogram') {
            series = state.chart.addHistogramSeries({
              priceScaleId: indicator.pane === 'separate' ? indicator.instanceId : '',
              priceFormat: { type: 'price', precision: state.config.precision, minMove: state.config.minMove },
              lastValueVisible: false,
              priceLineVisible: false
            });
          } else {
            series = state.chart.addLineSeries({
              color: definition.color,
              lineWidth: definition.lineWidth || 1.5,
              priceScaleId: indicator.pane === 'separate' ? indicator.instanceId : '',
              priceFormat: { type: 'price', precision: state.config.precision, minMove: state.config.minMove },
              lastValueVisible: false,
              priceLineVisible: false,
              crosshairMarkerVisible: false
            });
          }
          state.indicatorSeries[key] = series;

          if (indicator.pane === 'separate') {
            // Oscillators sit in the lower third, overlaid on their own
            // invisible scale rather than in a second chart instance.
            state.chart.priceScale(indicator.instanceId).applyOptions({
              scaleMargins: { top: 0.72, bottom: 0 },
              visible: false
            });
          }
        }

        series.setData(definition.points);
      });
    });
  }

  /** O(1) per indicator per tick — appends the newest value only. */
  function updateIndicators(values) {
    values.forEach(function (entry) {
      var key = entry.instanceId + ':' + entry.key;
      var series = state.indicatorSeries[key];
      if (!series || entry.value === null || entry.value === undefined) return;
      series.update({ time: entry.time, value: entry.value });
    });
  }

  // -- Commands --------------------------------------------------------

  function handle(command) {
    switch (command.type) {
      case 'setData':
        setData(command.candles);
        break;
      case 'updateCandle':
        updateCandle(command.candle);
        break;
      case 'setChartType': {
        // Swapping series type is a rebuild by necessity; preserve the
        // viewport across it rather than snapping to the right edge.
        var range = state.chart.timeScale().getVisibleLogicalRange();
        var wasFollowing = state.following;
        state.chart.removeSeries(state.mainSeries);
        state.config.chartType = command.chartType;
        state.mainSeries = createMainSeries(
          command.chartType,
          state.config.colors,
          state.config.precision,
          state.config.minMove
        );
        state.suppressRangeEvents = true;
        state.mainSeries.setData(state.candles.map(toSeriesPoint));
        if (range && !wasFollowing) {
          state.chart.timeScale().setVisibleLogicalRange(range);
        } else {
          state.chart.timeScale().scrollToRealTime();
        }
        setTimeout(function () { state.suppressRangeEvents = false; }, 60);
        break;
      }
      case 'setVolume':
        if (command.visible && !state.volumeSeries) {
          addVolume(state.config.colors);
          state.volumeSeries.setData(
            state.candles.map(function (c) { return toVolumePoint(c, state.config.colors); })
          );
        } else if (!command.visible && state.volumeSeries) {
          state.chart.removeSeries(state.volumeSeries);
          state.volumeSeries = null;
        }
        break;
      case 'setPriceLines':
        setPriceLines(command.bid, command.ask, command.last);
        break;
      case 'setIndicators':
        setIndicators(command.indicators);
        break;
      case 'updateIndicators':
        updateIndicators(command.values);
        break;
      case 'setTheme':
        state.config.colors = command.colors;
        state.config.precision = command.precision;
        state.config.minMove = command.minMove;
        state.chart.applyOptions(buildOptions(command.colors, command.precision, command.minMove));
        break;
      case 'scrollToRealtime':
        state.chart.timeScale().scrollToRealTime();
        state.following = true;
        post({ type: 'visibleRangeChanged', following: true });
        break;
      case 'fitContent':
        state.chart.timeScale().fitContent();
        break;
      default:
        break;
    }
  }

  // Primary channel: the native side injects a call to this directly.
  // injectJavaScript is used rather than WebView.postMessage because the
  // latter is deprecated and behaves differently across platforms.
  window.__chartHandle = function (json) {
    try {
      handle(JSON.parse(json));
    } catch (error) {
      post({ type: 'error', message: String(error && error.message ? error.message : error) });
    }
  };

  // Fallback for hosts that still deliver through the message event:
  // iOS dispatches on window, Android on document.
  function onMessage(event) {
    window.__chartHandle(event.data);
  }
  window.addEventListener('message', onMessage);
  document.addEventListener('message', onMessage);

  window.__chartInit = init;
  window.__chartReady = true;
})();
`;

/**
 * Builds the WebView document.
 *
 * The library and controller are inlined so the chart has no network
 * dependency at all — it renders identically on a plane.
 */
export const buildChartHtml = (config: ChartInitPayload): string => `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover" />
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  html, body { width: 100%; height: 100%; overflow: hidden; background: ${config.colors.surface}; }
  /* touch-action none hands every gesture to the chart, so a pinch zooms
     the price axis instead of zooming the WebView document. */
  #chart { width: 100%; height: 100%; touch-action: none; }
</style>
</head>
<body>
<div id="chart"></div>
<script>${CHART_LIBRARY_SOURCE}</script>
<script>${controllerScript}</script>
<script>
  window.__chartInit(${JSON.stringify(config)});
</script>
</body>
</html>`;
