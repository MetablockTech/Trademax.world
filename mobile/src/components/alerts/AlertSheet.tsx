import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { Button, Chip } from '@/components/common/Button';
import { TextField, ToggleRow } from '@/components/common/Controls';
import { Banner } from '@/components/common/Feedback';
import { Sheet } from '@/components/common/Sheet';
import { AppText } from '@/components/common/Text';
import { spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import { useAlertsStore } from '@/store/alertsStore';
import type { AlertChannels, AlertRuleRequest, PriceAlert } from '@/types/alerts';
import {
  DEFAULT_CHANNELS,
  INTERVALS,
  INTERVAL_LABELS,
  LIMITS,
  OPERATORS,
  SERIES,
  TRIGGERS,
  defaultMessage,
  fmtNum,
  type AlertCondition,
  type IntervalId,
  type OperatorId,
  type SeriesId,
  type TriggerId,
} from '@/utils/alertSpec';

/**
 * Create / edit an alert — the app's version of the web's TradingView-style
 * modal: one or more conditions (Price, Volume or an indicator, compared
 * with a value, another series, a channel or a move), an interval, how often
 * it may fire, when it expires, the message and where it is delivered.
 *
 * Opened from the Chart screen (the alarm button, or "Alert" on the
 * crosshair bar at the price under the finger) and from Signals & Alerts.
 */

/* ------------------------------ form model ----------------------------- */

interface SeriesForm {
  id: SeriesId;
  output?: string;
  params: Record<string, string>;
}

interface ConditionForm {
  key: string;
  left: SeriesForm;
  operator: OperatorId;
  rightKind: 'VALUE' | 'SERIES';
  value: string;
  right: SeriesForm;
  upper: string;
  lower: string;
  bars: string;
}

type ExpiryChoice = '1d' | '1w' | '1m' | '3m' | 'never' | 'keep';

const SERIES_IDS = Object.keys(SERIES) as SeriesId[];
const OPERATOR_IDS = Object.keys(OPERATORS) as OperatorId[];
const TRIGGER_IDS = Object.keys(TRIGGERS) as TriggerId[];
const EXPIRY: readonly { value: ExpiryChoice; label: string; days: number | null }[] = [
  { value: '1d', label: '1 day', days: 1 },
  { value: '1w', label: '1 week', days: 7 },
  { value: '1m', label: '1 month', days: 30 },
  { value: '3m', label: '3 months', days: 90 },
  { value: 'never', label: 'Open-ended', days: null },
];

let seq = 0;
const nextKey = (): string => `c${Date.now().toString(36)}${(seq += 1)}`;

const newSeries = (id: SeriesId): SeriesForm => {
  const def = SERIES[id];
  const params: Record<string, string> = {};
  for (const p of def.params) params[p.key] = String(p.default);
  return { id, output: def.outputs ? Object.keys(def.outputs)[0] : undefined, params };
};

const newCondition = (price = ''): ConditionForm => ({
  key: nextKey(),
  left: newSeries('PRICE'),
  operator: 'CROSSING',
  rightKind: 'VALUE',
  value: price,
  right: newSeries('EMA'),
  upper: '',
  lower: '',
  bars: '1',
});

const seriesFromStored = (s: AlertCondition['left'] | undefined): SeriesForm => {
  if (!s || !(s.id in SERIES)) return newSeries('PRICE');
  const out = newSeries(s.id);
  if (s.output) out.output = String(s.output);
  for (const p of SERIES[s.id].params) if (s[p.key] !== undefined) out.params[p.key] = String(s[p.key]);
  return out;
};

const conditionFromStored = (c: AlertCondition): ConditionForm => ({
  key: nextKey(),
  left: seriesFromStored(c.left),
  operator: c.operator in OPERATORS ? c.operator : 'CROSSING',
  rightKind: c.rightKind === 'SERIES' ? 'SERIES' : 'VALUE',
  value: c.value === undefined || c.value === null ? '' : String(c.value),
  right: c.right ? seriesFromStored(c.right) : newSeries('EMA'),
  upper: c.upper === undefined || c.upper === null ? '' : String(c.upper),
  lower: c.lower === undefined || c.lower === null ? '' : String(c.lower),
  bars: String(c.bars ?? 1),
});

const seriesToBody = (s: SeriesForm): Record<string, unknown> => ({
  id: s.id,
  ...(s.output ? { output: s.output } : {}),
  ...s.params,
});

const conditionToBody = (f: ConditionForm): Record<string, unknown> => {
  const kind = OPERATORS[f.operator].kind;
  const body: Record<string, unknown> = { left: seriesToBody(f.left), operator: f.operator };
  if (kind === 'cross' || kind === 'compare') {
    body.rightKind = f.rightKind;
    if (f.rightKind === 'SERIES') body.right = seriesToBody(f.right);
    else body.value = f.value;
  } else if (kind === 'channel') {
    body.upper = f.upper;
    body.lower = f.lower;
  } else {
    body.value = f.value;
    body.bars = f.bars;
  }
  return body;
};

/** The form as the server's stored shape — only for the live preview text. */
const conditionForPreview = (f: ConditionForm): AlertCondition => {
  const num = (v: string): number | undefined => (v.trim() === '' ? undefined : Number(v));
  const series = (s: SeriesForm): AlertCondition['left'] => {
    const out: AlertCondition['left'] = { id: s.id };
    if (s.output) out.output = s.output;
    for (const [k, v] of Object.entries(s.params)) out[k] = num(v);
    return out;
  };
  return {
    left: series(f.left),
    operator: f.operator,
    rightKind: f.rightKind,
    value: num(f.value),
    right: series(f.right),
    upper: num(f.upper),
    lower: num(f.lower),
    bars: num(f.bars),
  };
};

/** The first thing missing, in the server's words, or null. */
const problemWith = (f: ConditionForm, i: number): string | null => {
  const where = `Condition ${i + 1}`;
  const kind = OPERATORS[f.operator].kind;
  const isNum = (v: string): boolean => v.trim() !== '' && Number.isFinite(Number(v));
  if ((kind === 'cross' || kind === 'compare') && f.rightKind === 'VALUE' && !isNum(f.value)) return `${where}: enter the value to compare with.`;
  if (kind === 'channel' && (!isNum(f.upper) || !isNum(f.lower))) return `${where}: enter both channel bounds.`;
  if (kind === 'moving' && (!isNum(f.value) || Number(f.value) <= 0)) return `${where}: enter how far it must move (above zero).`;
  return null;
};

/** A number field that also takes a minus sign (MACD, CCI and %R go below zero). */
function SignedField({ label, value, onChange, placeholder }: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}): React.JSX.Element {
  const handle = useCallback((text: string) => {
    const t = text.replace(/,/g, '.');
    if (t === '' || /^-?\d*\.?\d*$/.test(t)) onChange(t);
  }, [onChange]);
  return (
    <TextField label={label} value={value} onChange={handle} placeholder={placeholder} keyboardType="numbers-and-punctuation" />
  );
}

/** A row of chips that scrolls sideways when it does not fit. */
function ChipRow<T extends string>({ options, value, onChange }: {
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}): React.JSX.Element {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
      {options.map((o) => (
        <Chip key={o.value} label={o.label} active={o.value === value} onPress={() => onChange(o.value)} compact />
      ))}
    </ScrollView>
  );
}

function SeriesEditor({ series, onChange }: { series: SeriesForm; onChange: (s: SeriesForm) => void }): React.JSX.Element {
  const def = SERIES[series.id];
  return (
    <View style={styles.gap}>
      <ChipRow
        options={SERIES_IDS.map((id) => ({ value: id, label: SERIES[id].label }))}
        value={series.id}
        onChange={(id) => onChange(newSeries(id))}
      />
      {def.outputs ? (
        <ChipRow
          options={Object.entries(def.outputs).map(([k, label]) => ({ value: k, label }))}
          value={series.output ?? Object.keys(def.outputs)[0] ?? ''}
          onChange={(output) => onChange({ ...series, output })}
        />
      ) : null}
      {def.params.length > 0 ? (
        <View style={styles.paramRow}>
          {def.params.map((p) => (
            <View key={p.key} style={styles.flex}>
              <SignedField
                label={p.label}
                value={series.params[p.key] ?? ''}
                onChange={(v) => onChange({ ...series, params: { ...series.params, [p.key]: v } })}
              />
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

/* --------------------------------- sheet -------------------------------- */

export interface AlertSheetProps {
  visible: boolean;
  onClose: () => void;
  /** The symbol a new alert is on (ignored when editing). */
  symbol?: string;
  /** Where a new price alert starts. */
  price?: number | null;
  /** The chart's timeframe, for a new alert's interval. */
  interval?: string;
  /** Price decimals for the start value. */
  precision?: number;
  /** An existing alert to edit. */
  alert?: PriceAlert | null;
  /** Show a Symbol field — for screens that are not about one instrument. */
  pickSymbol?: boolean;
  onSaved?: (alert: PriceAlert) => void;
}

export const AlertSheet = ({
  visible,
  onClose,
  symbol: symbolProp,
  price,
  interval: intervalProp,
  precision = 2,
  alert = null,
  pickSymbol = false,
  onSaved,
}: AlertSheetProps): React.JSX.Element => {
  const { colors } = useTheme();
  const saveRule = useAlertsStore((s) => s.saveRule);
  const submitting = useAlertsStore((s) => s.submitting);

  const editing = Boolean(alert);
  const [typedSymbol, setTypedSymbol] = useState('');
  const symbol = (alert?.symbol ?? (pickSymbol ? typedSymbol : symbolProp) ?? '').trim().toUpperCase();

  const startPrice = useMemo(() => {
    const p = Number(price);
    return Number.isFinite(p) && p > 0 ? String(Number(p.toFixed(Math.max(0, Math.min(precision, 8))))) : '';
  }, [price, precision]);

  const [conditions, setConditions] = useState<ConditionForm[]>([]);
  const [interval, setIntervalId] = useState<IntervalId>('1m');
  const [trigger, setTrigger] = useState<TriggerId>('ONCE');
  const [expiry, setExpiry] = useState<ExpiryChoice>('1m');
  const [message, setMessage] = useState('');
  const [channels, setChannels] = useState<AlertChannels>({ ...DEFAULT_CHANNELS });
  const [error, setError] = useState<string | null>(null);

  // Re-seed every time the sheet opens, from the alert or the chart.
  useEffect(() => {
    if (!visible) return;
    if (alert) {
      setConditions(alert.conditions.length ? alert.conditions.map(conditionFromStored) : [newCondition()]);
      setIntervalId(alert.interval);
      setTrigger(alert.trigger);
      const live = alert.expiresAt && new Date(alert.expiresAt).getTime() > Date.now();
      setExpiry(alert.expiresAt === null ? 'never' : live ? 'keep' : '1m');
      setMessage(alert.message ?? '');
      setChannels(alert.channels);
    } else {
      setConditions([newCondition(startPrice)]);
      const tf = String(intervalProp ?? '1m').toLowerCase();
      setIntervalId((INTERVALS as readonly string[]).includes(tf) ? (tf as IntervalId) : '1m');
      setTrigger('ONCE');
      setExpiry('1m');
      setMessage('');
      setChannels({ ...DEFAULT_CHANNELS });
      setTypedSymbol(symbolProp ?? '');
    }
    setError(null);
  }, [visible, alert, startPrice, intervalProp, symbolProp]);

  const patch = (key: string, p: Partial<ConditionForm>): void =>
    setConditions((list) => list.map((c) => (c.key === key ? { ...c, ...p } : c)));

  const preview = useMemo(() => {
    if (!conditions.length || conditions.some((c, i) => problemWith(c, i))) return '';
    try {
      return defaultMessage({ symbol, conditions: conditions.map(conditionForPreview), interval });
    } catch {
      return '';
    }
  }, [conditions, symbol, interval]);

  const expiryOptions = useMemo(() => {
    const keep = alert?.expiresAt && new Date(alert.expiresAt).getTime() > Date.now()
      ? [{ value: 'keep' as ExpiryChoice, label: `Until ${new Date(alert.expiresAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}` }]
      : [];
    return [...keep, ...EXPIRY.map((e) => ({ value: e.value, label: e.label }))];
  }, [alert]);

  const submit = async (): Promise<void> => {
    if (!symbol) { setError('Enter the symbol this alert is on.'); return; }
    const problem = conditions.map(problemWith).find(Boolean);
    if (problem) { setError(problem); return; }
    if (!channels.app && !channels.toast && !channels.email) { setError('Pick at least one way to be notified.'); return; }
    const choice = EXPIRY.find((e) => e.value === expiry);
    const req: AlertRuleRequest = {
      symbol,
      conditions: conditions.map(conditionToBody),
      interval,
      trigger,
      expiresAt: expiry === 'keep'
        ? alert?.expiresAt ?? undefined
        : expiry === 'never' ? null : new Date(Date.now() + (choice?.days ?? 30) * 86400000).toISOString(),
      message: message.trim(),
      channels,
    };
    try {
      const saved = await saveRule(req, alert?.id);
      onSaved?.(saved);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The alert could not be saved.');
    }
  };

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title={editing ? 'Edit alert' : 'Create alert'}
      subtitle={symbol || undefined}
      footer={(
        <View style={styles.footer}>
          <View style={styles.flex}><Button label="Cancel" variant="secondary" fullWidth onPress={onClose} /></View>
          <View style={styles.flex}>
            <Button label={editing ? 'Save' : 'Create'} fullWidth loading={submitting} onPress={() => void submit()} />
          </View>
        </View>
      )}
    >
      {error ? <Banner message={error} tone="danger" /> : null}

      {pickSymbol && !editing ? (
        <TextField label="Symbol" value={typedSymbol} onChange={setTypedSymbol} placeholder="e.g. XAUUSD" autoCapitalize="characters" />
      ) : null}

      {conditions.map((c, i) => {
        const kind = OPERATORS[c.operator].kind;
        return (
          <View key={c.key} style={[styles.block, { borderColor: colors.border }]}>
            <View style={styles.blockHead}>
              <AppText variant="micro" tone="tertiary" uppercase>{i === 0 ? 'Condition' : 'and'}</AppText>
              {conditions.length > 1 ? (
                <Pressable
                  onPress={() => setConditions((list) => list.filter((x) => x.key !== c.key))}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel="Remove this condition"
                >
                  <AppText variant="label" tone="down">×</AppText>
                </Pressable>
              ) : null}
            </View>

            <SeriesEditor series={c.left} onChange={(left) => patch(c.key, { left })} />

            <ChipRow
              options={OPERATOR_IDS.map((id) => ({ value: id, label: OPERATORS[id].label }))}
              value={c.operator}
              onChange={(operator) => patch(c.key, { operator })}
            />

            {kind === 'cross' || kind === 'compare' ? (
              <View style={styles.gap}>
                <ChipRow
                  options={[{ value: 'VALUE' as const, label: 'Value' }, { value: 'SERIES' as const, label: 'Another series' }]}
                  value={c.rightKind}
                  onChange={(rightKind) => patch(c.key, { rightKind })}
                />
                {c.rightKind === 'VALUE' ? (
                  <SignedField label="Value" value={c.value} onChange={(value) => patch(c.key, { value })} placeholder="0" />
                ) : (
                  <SeriesEditor series={c.right} onChange={(right) => patch(c.key, { right })} />
                )}
              </View>
            ) : null}

            {kind === 'channel' ? (
              <View style={styles.paramRow}>
                <View style={styles.flex}><SignedField label="Upper bound" value={c.upper} onChange={(upper) => patch(c.key, { upper })} /></View>
                <View style={styles.flex}><SignedField label="Lower bound" value={c.lower} onChange={(lower) => patch(c.key, { lower })} /></View>
              </View>
            ) : null}

            {kind === 'moving' ? (
              <View style={styles.paramRow}>
                <View style={styles.flex}>
                  <SignedField label={OPERATORS[c.operator].percent ? 'By (%)' : 'By'} value={c.value} onChange={(value) => patch(c.key, { value })} />
                </View>
                <View style={styles.flex}>
                  <SignedField label="Within (bars)" value={c.bars} onChange={(bars) => patch(c.key, { bars })} />
                </View>
              </View>
            ) : null}
          </View>
        );
      })}

      {conditions.length < LIMITS.maxConditions ? (
        <Button
          label="+ Add condition"
          variant="ghost"
          onPress={() => setConditions((list) => [...list, { ...newCondition(), left: newSeries('RSI'), operator: 'GREATER_THAN', value: '70' }])}
        />
      ) : null}

      <View style={styles.gap}>
        <AppText variant="micro" tone="tertiary" uppercase>Interval</AppText>
        <ChipRow options={INTERVALS.map((tf) => ({ value: tf, label: INTERVAL_LABELS[tf] }))} value={interval} onChange={setIntervalId} />
      </View>

      <View style={styles.gap}>
        <AppText variant="micro" tone="tertiary" uppercase>Trigger</AppText>
        <ChipRow options={TRIGGER_IDS.map((t) => ({ value: t, label: TRIGGERS[t].label }))} value={trigger} onChange={setTrigger} />
        <AppText variant="caption" tone="tertiary">{TRIGGERS[trigger].help}</AppText>
      </View>

      <View style={styles.gap}>
        <AppText variant="micro" tone="tertiary" uppercase>Expiration</AppText>
        <ChipRow options={expiryOptions} value={expiry} onChange={setExpiry} />
      </View>

      <TextField
        label="Message"
        value={message}
        onChange={setMessage}
        placeholder={preview || 'What this alert means'}
        autoCapitalize="sentences"
      />

      <View>
        <AppText variant="micro" tone="tertiary" uppercase>Notifications</AppText>
        <ToggleRow label="App & push" description="Bell notification and a push to this phone" value={channels.app} onChange={(app) => setChannels((ch) => ({ ...ch, app }))} />
        <ToggleRow label="Web popup" description="An on-screen popup in the web terminal" value={channels.toast} onChange={(toast) => setChannels((ch) => ({ ...ch, toast }))} />
        <ToggleRow label="Email" description="An email to your account address" value={channels.email} onChange={(email) => setChannels((ch) => ({ ...ch, email }))} />
      </View>

      {preview ? (
        <AppText variant="caption" tone="tertiary">
          Fires as: {message.trim() || preview}
        </AppText>
      ) : null}
      {startPrice && !editing ? (
        <AppText variant="micro" tone="tertiary">Started at {fmtNum(startPrice)}</AppText>
      ) : null}
    </Sheet>
  );
};

const styles = StyleSheet.create({
  block: { gap: spacing.sm, padding: spacing.md, borderWidth: StyleSheet.hairlineWidth, borderRadius: 12 },
  blockHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  chipRow: { gap: spacing.xs, paddingVertical: 2 },
  gap: { gap: spacing.xs },
  paramRow: { flexDirection: 'row', gap: spacing.sm },
  flex: { flex: 1 },
  footer: { flexDirection: 'row', gap: spacing.md },
});
