import { macdDefinition, rsiDefinition, stochasticDefinition } from './momentum';
import { bollingerDefinition, emaDefinition, maDefinition, smaDefinition } from './trend';
import type { IndicatorDefinition, IndicatorId, IndicatorInstance, IndicatorParams } from './types';
import { atrDefinition } from './volatility';

export * from './types';
export { INDICATOR_COLORS } from './trend';
export { trueRange } from './volatility';

/**
 * The indicator registry.
 *
 * Adding an indicator means adding one definition here — the chart, the
 * settings sheet and the incremental update path all read from this map,
 * so no screen needs a switch statement over indicator ids.
 */
export const INDICATORS: Record<IndicatorId, IndicatorDefinition> = {
  ma: maDefinition,
  sma: smaDefinition,
  ema: emaDefinition,
  rsi: rsiDefinition,
  macd: macdDefinition,
  bollinger: bollingerDefinition,
  stochastic: stochasticDefinition,
  atr: atrDefinition,
};

export const INDICATOR_LIST: readonly IndicatorDefinition[] = [
  maDefinition,
  smaDefinition,
  emaDefinition,
  bollingerDefinition,
  rsiDefinition,
  macdDefinition,
  stochasticDefinition,
  atrDefinition,
];

export const getIndicator = (id: IndicatorId): IndicatorDefinition => {
  const definition = INDICATORS[id];
  if (!definition) throw new Error(`Unknown indicator: ${id}`);
  return definition;
};

export const defaultParams = (id: IndicatorId): IndicatorParams => {
  const definition = getIndicator(id);
  const params: IndicatorParams = {};
  for (const spec of definition.params) params[spec.key] = spec.default;
  return params;
};

let instanceCounter = 0;

export const createInstance = (id: IndicatorId, params?: IndicatorParams): IndicatorInstance => {
  instanceCounter += 1;
  return {
    instanceId: `${id}_${instanceCounter}`,
    id,
    params: params ?? defaultParams(id),
    enabled: true,
  };
};

/** Human-readable summary for the chart legend, e.g. "EMA 21". */
export const describeInstance = (instance: IndicatorInstance): string => {
  const definition = getIndicator(instance.id);
  const period = instance.params.period;
  if (period !== undefined) return `${definition.name.split(' ')[0]} ${period}`;
  if (instance.id === 'macd') {
    return `MACD ${instance.params.fast}/${instance.params.slow}/${instance.params.signal}`;
  }
  return definition.name;
};
