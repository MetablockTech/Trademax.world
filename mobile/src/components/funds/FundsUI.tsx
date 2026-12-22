import * as Clipboard from 'expo-clipboard';
import React, { memo, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Pressable,
  StyleSheet,
  TextInput,
  View,
  type KeyboardTypeOptions,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { Button } from '@/components/common/Button';
import { Sheet } from '@/components/common/Sheet';
import { AppText } from '@/components/common/Text';
import { fontSize, radius, spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import { useToastStore } from '@/store/toastStore';
import { currencySymbol } from '@/utils/format';
import { statusLabel, statusTone, type StatusTone } from '@/utils/funds';

import { CheckGlyph, ChevronGlyph, CloseGlyph, CopyGlyph } from './FundsIcons';

/**
 * The building blocks every Funds view shares — the web Wallet's cards,
 * stepper, selectable method cards, select boxes and review rows, in the
 * app's own theme.
 */

/** The web's accent tints, for icon badges. Readable on light and on black. */
export const TINT = {
  blue: '#3B82F6',
  indigo: '#1D4ED8',
  purple: '#8B5CF6',
  green: '#16A34A',
  amber: '#F59E0B',
  sky: '#0EA5E9',
  red: '#DC2626',
} as const;

/* ── Surfaces ──────────────────────────────────────────────────────── */

export const FCard = ({
  children,
  style,
  border,
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  /** A coloured border — the selected or warning state. */
  border?: string;
}): React.JSX.Element => {
  const { colors } = useTheme();
  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: colors.surface,
          borderColor: border ?? colors.border,
          borderWidth: border ? 1.5 : StyleSheet.hairlineWidth,
        },
        style,
      ]}
    >
      {children}
    </View>
  );
};

/** A view's heading: a title, a line under it, and an action on the right. */
export const ViewTitle = memo(function ViewTitle({
  title,
  subtitle,
  right,
}: {
  title: string;
  subtitle?: string;
  right?: ReactNode;
}) {
  return (
    <View style={styles.viewTitle}>
      <View style={styles.flex}>
        <AppText variant="title" weight="700">
          {title}
        </AppText>
        {subtitle ? (
          <AppText variant="caption" tone="secondary" style={styles.subtitle}>
            {subtitle}
          </AppText>
        ) : null}
      </View>
      {right}
    </View>
  );
});

/** A card's header row: bold title, optional link on the right. */
export const CardHeader = memo(function CardHeader({
  title,
  count,
  action,
}: {
  title: string;
  count?: number;
  action?: { label: string; onPress: () => void };
}) {
  return (
    <View style={styles.cardHeader}>
      <AppText variant="label" weight="700" style={styles.flex}>
        {title}
        {count !== undefined ? <AppText variant="label" tone="tertiary" weight="600">{`  (${count})`}</AppText> : null}
      </AppText>
      {action ? <LinkText label={action.label} onPress={action.onPress} /> : null}
    </View>
  );
});

export const LinkText = memo(function LinkText({
  label,
  onPress,
  tone = 'accent',
}: {
  label: string;
  onPress: () => void;
  tone?: 'accent' | 'up' | 'down' | 'secondary';
}) {
  return (
    <Pressable onPress={onPress} hitSlop={8} accessibilityRole="button">
      <AppText variant="caption" tone={tone} weight="700">
        {label}
      </AppText>
    </Pressable>
  );
});

/** A glyph on a soft square of its own colour — the web's icon badge. */
export const IconBadge = ({ tint, size = 36, children }: { tint: string; size?: number; children: ReactNode }): React.JSX.Element => (
  <View style={[styles.iconBadge, { width: size, height: size, borderRadius: size * 0.3, backgroundColor: `${tint}22` }]}>
    {children}
  </View>
);

/** Two letters on the accent — accounts and recipients. */
export const Initials = memo(function Initials({
  text,
  size = 40,
  tint = TINT.indigo,
  round = false,
}: {
  text: string;
  size?: number;
  tint?: string;
  round?: boolean;
}) {
  return (
    <View style={[styles.iconBadge, { width: size, height: size, borderRadius: round ? size / 2 : size * 0.28, backgroundColor: `${tint}1F` }]}>
      <AppText weight="700" style={{ color: tint, fontSize: size * 0.34 }}>
        {text.slice(0, 2).toUpperCase()}
      </AppText>
    </View>
  );
});

/* ── Pills ─────────────────────────────────────────────────────────── */

export const Tag = memo(function Tag({ label, tone }: { label: string; tone: StatusTone }) {
  const { colors } = useTheme();
  const background = {
    up: colors.upSoft,
    down: colors.downSoft,
    warning: colors.warningSoft,
    accent: colors.accentSoft,
    secondary: colors.surfaceSunken,
  }[tone];
  return (
    <View style={[styles.tag, { backgroundColor: background }]}>
      <AppText variant="micro" tone={tone} weight="700" uppercase numberOfLines={1}>
        {label}
      </AppText>
    </View>
  );
});

/** A transaction's status — the web's TxStatus colours and words. */
export const StatusBadge = memo(function StatusBadge({ status, raw = false }: { status: string; raw?: boolean }) {
  return <Tag label={raw ? String(status || 'UNKNOWN').toUpperCase() : statusLabel(status)} tone={statusTone(status)} />;
});

/* ── The stepper ───────────────────────────────────────────────────── */

export const StepBar = memo(function StepBar({
  steps,
  index,
}: {
  steps: readonly { id: string; label: string }[];
  index: number;
}) {
  const { colors } = useTheme();
  const current = steps[index];
  return (
    <View style={styles.stepWrap}>
      <View style={styles.stepRow}>
        {steps.map((s, i) => {
          const done = i < index;
          const active = i === index;
          return (
            <React.Fragment key={s.id}>
              <View
                style={[
                  styles.stepDot,
                  {
                    backgroundColor: active ? colors.accent : done ? colors.accentSoft : colors.surfaceSunken,
                    borderColor: active || done ? colors.accent : colors.border,
                  },
                ]}
              >
                {done ? (
                  <CheckGlyph color={colors.accent} size={12} />
                ) : (
                  <AppText variant="caption" weight="700" style={{ color: active ? colors.onAccent : colors.textTertiary }}>
                    {i + 1}
                  </AppText>
                )}
              </View>
              {i < steps.length - 1 ? (
                <View style={[styles.stepLine, { borderColor: done ? colors.accent : colors.borderStrong }]} />
              ) : null}
            </React.Fragment>
          );
        })}
      </View>
      {current ? (
        <AppText variant="caption" tone="secondary" weight="600">
          Step {index + 1} of {steps.length} · {current.label}
        </AppText>
      ) : null}
    </View>
  );
});

/* ── Choosing ──────────────────────────────────────────────────────── */

export const Radio = ({ on, square = false }: { on: boolean; square?: boolean }): React.JSX.Element => {
  const { colors } = useTheme();
  return (
    <View
      style={[
        styles.radio,
        square ? { borderRadius: radius.sm } : null,
        { borderColor: on ? colors.accent : colors.borderStrong, backgroundColor: on ? colors.accent : 'transparent' },
      ]}
    >
      {on ? <CheckGlyph color={colors.onAccent} size={10} /> : null}
    </View>
  );
};

/**
 * A selectable card — a payment method, an account, a destination. The whole
 * card is the target; the radio in the corner says which is chosen.
 */
export const ChoiceCard = memo(function ChoiceCard({
  selected,
  onPress,
  disabled = false,
  icon,
  title,
  sub,
  meta,
  badge,
  children,
}: {
  selected: boolean;
  onPress: () => void;
  disabled?: boolean;
  icon?: ReactNode;
  title: string;
  sub?: string;
  meta?: string;
  badge?: ReactNode;
  children?: ReactNode;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="radio"
      accessibilityState={{ selected, disabled }}
      style={({ pressed }) => [
        styles.choice,
        {
          borderColor: selected ? colors.accent : colors.border,
          backgroundColor: selected ? colors.accentSoft : colors.surface,
          opacity: disabled ? 0.45 : pressed ? 0.85 : 1,
        },
      ]}
    >
      <View style={styles.choiceTop}>
        {icon}
        <View style={styles.flex}>
          <View style={styles.inline}>
            <AppText variant="label" weight="700" numberOfLines={1} style={styles.shrink}>
              {title}
            </AppText>
            {badge}
          </View>
          {sub ? (
            <AppText variant="caption" tone="tertiary" numberOfLines={2}>
              {sub}
            </AppText>
          ) : null}
          {meta ? (
            <AppText variant="caption" tone="secondary" numeric>
              {meta}
            </AppText>
          ) : null}
        </View>
        <Radio on={selected} />
      </View>
      {children}
    </Pressable>
  );
});

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  sub?: string;
  disabled?: boolean;
}

/**
 * The web's <select>: a field showing the choice, a sheet to change it.
 * The sheet mounts only while open.
 */
export function SelectField<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
  sheetTitle,
  compact = false,
}: {
  label?: string;
  value: T;
  options: readonly SelectOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  sheetTitle?: string;
  compact?: boolean;
}): React.JSX.Element {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const current = options.find((o) => o.value === value);
  return (
    <View style={styles.fieldWrap}>
      {label ? <FieldLabel>{label}</FieldLabel> : null}
      <Pressable
        onPress={() => setOpen(true)}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={label ?? sheetTitle}
        style={[
          styles.select,
          compact ? styles.selectCompact : null,
          { borderColor: colors.border, backgroundColor: disabled ? colors.surfaceSunken : colors.surface, opacity: disabled ? 0.7 : 1 },
        ]}
      >
        <AppText variant="label" weight="600" numberOfLines={1} style={styles.flex}>
          {current?.label ?? '—'}
        </AppText>
        <ChevronGlyph color={colors.textTertiary} size={14} />
      </Pressable>
      {open ? (
        <Sheet visible onClose={() => setOpen(false)} title={sheetTitle ?? label ?? 'Choose'}>
          <View style={styles.optionList}>
            {options.map((o) => {
              const on = o.value === value;
              return (
                <Pressable
                  key={o.value}
                  disabled={o.disabled}
                  onPress={() => {
                    onChange(o.value);
                    setOpen(false);
                  }}
                  style={({ pressed }) => [
                    styles.option,
                    { backgroundColor: on ? colors.accentSoft : pressed ? colors.surfaceSunken : 'transparent', opacity: o.disabled ? 0.4 : 1 },
                  ]}
                >
                  <View style={styles.flex}>
                    <AppText variant="label" weight={on ? '700' : '500'} tone={on ? 'accent' : 'default'}>
                      {o.label}
                    </AppText>
                    {o.sub ? (
                      <AppText variant="caption" tone="tertiary">
                        {o.sub}
                      </AppText>
                    ) : null}
                  </View>
                  <Radio on={on} />
                </Pressable>
              );
            })}
          </View>
        </Sheet>
      ) : null}
    </View>
  );
}

/** Small chips in a row — amount presets, percent shortcuts. */
export const PresetRow = memo(function PresetRow({
  options,
  onPick,
}: {
  options: readonly { key: string; label: string; selected?: boolean }[];
  onPick: (key: string) => void;
}) {
  const { colors } = useTheme();
  return (
    <View style={styles.presets}>
      {options.map((o) => (
        <Pressable
          key={o.key}
          onPress={() => onPick(o.key)}
          style={({ pressed }) => [
            styles.preset,
            {
              borderColor: o.selected ? colors.accent : colors.border,
              backgroundColor: o.selected ? colors.accentSoft : colors.surface,
              opacity: pressed ? 0.8 : 1,
            },
          ]}
        >
          <AppText variant="label" weight="700" tone={o.selected ? 'accent' : 'default'} numeric numberOfLines={1}>
            {o.label}
          </AppText>
        </Pressable>
      ))}
    </View>
  );
});

/* ── Typing ────────────────────────────────────────────────────────── */

export const FieldLabel = ({ children }: { children: ReactNode }): React.JSX.Element => (
  <AppText variant="micro" tone="tertiary" weight="700" uppercase>
    {children}
  </AppText>
);

export const FInput = memo(function FInput({
  label,
  value,
  onChange,
  placeholder,
  keyboardType,
  maxLength,
  autoCapitalize = 'none',
  error,
  hint,
  mono = false,
  editable = true,
  left,
}: {
  label?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  keyboardType?: KeyboardTypeOptions;
  maxLength?: number;
  autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters';
  error?: string | null;
  hint?: string;
  mono?: boolean;
  editable?: boolean;
  left?: ReactNode;
}) {
  const { colors } = useTheme();
  return (
    <View style={styles.fieldWrap}>
      {label ? <FieldLabel>{label}</FieldLabel> : null}
      <View style={[styles.input, { borderColor: error ? colors.down : colors.border, backgroundColor: editable ? colors.surface : colors.surfaceSunken }]}>
        {left}
        <TextInput
          value={value}
          onChangeText={onChange}
          placeholder={placeholder}
          placeholderTextColor={colors.textTertiary}
          keyboardType={keyboardType}
          maxLength={maxLength}
          autoCapitalize={autoCapitalize}
          autoCorrect={false}
          editable={editable}
          style={[styles.inputText, { color: colors.text }, mono ? styles.mono : null]}
        />
      </View>
      {error ? (
        <AppText variant="caption" tone="down" weight="600">
          {error}
        </AppText>
      ) : hint ? (
        <AppText variant="caption" tone="tertiary">
          {hint}
        </AppText>
      ) : null}
    </View>
  );
});

/** Digits and one separator; the value stays the string that was typed. */
export const sanitiseAmount = (text: string): string | null => {
  const normalised = text.replace(/,/g, '.');
  return normalised === '' || /^\d*\.?\d*$/.test(normalised) ? normalised : null;
};

/**
 * The web's "Custom amount" box: the currency's symbol, a large figure, and
 * the currency picker inside the field on the right.
 */
export const AmountField = memo(function AmountField({
  label = 'Amount',
  value,
  onChange,
  currency,
  currencies,
  onCurrency,
  currencyLocked = false,
  error,
  hint,
}: {
  label?: string;
  value: string;
  onChange: (value: string) => void;
  currency: string;
  currencies?: readonly string[];
  onCurrency?: (currency: string) => void;
  currencyLocked?: boolean;
  error?: string | null;
  hint?: string;
}) {
  const { colors } = useTheme();
  const symbol = currencySymbol(currency);
  return (
    <View style={styles.fieldWrap}>
      <FieldLabel>{label}</FieldLabel>
      <View style={[styles.amount, { borderColor: error ? colors.down : colors.border, backgroundColor: colors.surface }]}>
        <AppText variant="heading" tone="tertiary" weight="600">
          {symbol || currency}
        </AppText>
        <TextInput
          value={value}
          onChangeText={(t) => {
            const next = sanitiseAmount(t);
            if (next !== null) onChange(next);
          }}
          placeholder="0.00"
          placeholderTextColor={colors.textTertiary}
          keyboardType="decimal-pad"
          style={[styles.amountText, { color: error ? colors.down : colors.text }]}
          accessibilityLabel={`${label} in ${currency}`}
        />
        {currencies && onCurrency && !currencyLocked ? (
          <View style={styles.amountCcy}>
            <SelectField
              compact
              value={currency}
              options={currencies.map((c) => ({ value: c, label: c }))}
              onChange={onCurrency}
              sheetTitle="Currency"
            />
          </View>
        ) : (
          <View style={[styles.ccyStatic, { backgroundColor: colors.surfaceSunken }]}>
            <AppText variant="caption" weight="700" tone="secondary">
              {currency}
            </AppText>
          </View>
        )}
      </View>
      {error ? (
        <AppText variant="caption" tone="down" weight="600">
          {error}
        </AppText>
      ) : hint ? (
        <AppText variant="caption" tone="tertiary" numeric>
          {hint}
        </AppText>
      ) : null}
    </View>
  );
});

/* ── Saying things ─────────────────────────────────────────────────── */

type NoticeTone = 'info' | 'warning' | 'danger' | 'success';

export const Notice = memo(function Notice({
  tone = 'info',
  title,
  children,
  icon,
}: {
  tone?: NoticeTone;
  title?: string;
  children?: ReactNode;
  icon?: ReactNode;
}) {
  const { colors } = useTheme();
  const palette = {
    info: { bg: colors.accentSoft, fg: 'accent' as const },
    warning: { bg: colors.warningSoft, fg: 'warning' as const },
    danger: { bg: colors.downSoft, fg: 'down' as const },
    success: { bg: colors.upSoft, fg: 'up' as const },
  }[tone];
  return (
    <View style={[styles.notice, { backgroundColor: palette.bg }]}>
      {icon}
      <View style={styles.flex}>
        {title ? (
          <AppText variant="label" tone={palette.fg} weight="700">
            {title}
          </AppText>
        ) : null}
        {typeof children === 'string' ? (
          <AppText variant="caption" tone="secondary">
            {children}
          </AppText>
        ) : (
          children
        )}
      </View>
    </View>
  );
});

/** A label and its value on one line — review rows, detail rows. */
export const KV = memo(function KV({
  label,
  value,
  tone = 'default',
  mono = false,
  strong = false,
}: {
  label: string;
  value: string;
  tone?: 'default' | 'up' | 'down' | 'warning' | 'accent' | 'secondary';
  mono?: boolean;
  strong?: boolean;
}) {
  return (
    <View style={styles.kv}>
      <AppText variant="label" tone="tertiary">
        {label}
      </AppText>
      <AppText
        variant="label"
        tone={tone}
        weight={strong ? '700' : '600'}
        numeric={mono}
        style={[styles.kvValue, mono ? styles.mono : null]}
        selectable
      >
        {value}
      </AppText>
    </View>
  );
});

/** One figure on a soft tile — MiniStat / SummaryTile / Stat. */
export const Tile = memo(function Tile({
  label,
  value,
  tone = 'default',
  icon,
  foot,
  footTone = 'tertiary',
  big = false,
}: {
  label: string;
  value: string;
  tone?: 'default' | 'up' | 'down' | 'warning' | 'accent';
  icon?: ReactNode;
  foot?: string;
  footTone?: 'tertiary' | 'up' | 'down';
  big?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <View style={[styles.tile, { backgroundColor: colors.surfaceAlt, borderColor: colors.border }]}>
      {icon}
      <AppText variant="micro" tone="tertiary" weight="700" uppercase numberOfLines={1}>
        {label}
      </AppText>
      <AppText variant={big ? 'heading' : 'label'} tone={tone} weight="700" numeric numberOfLines={1} adjustsFontSizeToFit>
        {value}
      </AppText>
      {foot ? (
        <AppText variant="micro" tone={footTone} weight="600" numberOfLines={1}>
          {foot}
        </AppText>
      ) : null}
    </View>
  );
});

/** Tiles in even rows of `columns`. */
export const Grid = ({ children, columns = 2 }: { children: ReactNode; columns?: number }): React.JSX.Element => {
  const items = React.Children.toArray(children);
  const rows: ReactNode[][] = [];
  for (let i = 0; i < items.length; i += columns) rows.push(items.slice(i, i + columns));
  return (
    <View style={styles.grid}>
      {rows.map((row, r) => (
        <View key={r} style={styles.gridRow}>
          {row.map((cell, c) => (
            <View key={c} style={styles.flex}>
              {cell}
            </View>
          ))}
          {Array.from({ length: columns - row.length }, (_, k) => (
            <View key={`pad-${k}`} style={styles.flex} />
          ))}
        </View>
      ))}
    </View>
  );
};

/* ── Copying ───────────────────────────────────────────────────────── */

/**
 * Copies to the clipboard, ticks for a moment, and says so. A value meant to
 * be pasted into a banking app should never have to be retyped from memory —
 * that is how money reaches the wrong account.
 */
export const CopyButton = memo(function CopyButton({ value, label }: { value: string; label: string }) {
  const { colors } = useTheme();
  const show = useToastStore((s) => s.show);
  const [done, setDone] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const onPress = useCallback(() => {
    void Clipboard.setStringAsync(value).then(
      () => {
        setDone(true);
        show({ tone: 'accent', title: `${label} copied` });
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setDone(false), 1200);
      },
      () => show({ tone: 'down', title: 'Copy failed' }),
    );
  }, [label, show, value]);
  return (
    <Pressable onPress={onPress} hitSlop={8} accessibilityRole="button" accessibilityLabel={`Copy ${label}`} style={styles.copy}>
      {done ? <CheckGlyph color={colors.up} size={14} /> : <CopyGlyph color={colors.textTertiary} size={14} />}
    </Pressable>
  );
});

/* ── The wizard's header and footer ───────────────────────────────── */

/** A wizard's top row: its badge, title and line, Support, and a close. */
export const WizardHeader = memo(function WizardHeader({
  icon,
  tint,
  title,
  subtitle,
  onSupport,
  onClose,
}: {
  icon: ReactNode;
  tint: string;
  title: string;
  subtitle: string;
  onSupport: () => void;
  onClose: () => void;
}) {
  const { colors } = useTheme();
  return (
    <View style={styles.wizardHead}>
      <IconBadge tint={tint} size={40}>
        {icon}
      </IconBadge>
      <View style={styles.flex}>
        <AppText variant="heading" weight="700">
          {title}
        </AppText>
        <AppText variant="caption" tone="secondary">
          {subtitle}
        </AppText>
      </View>
      <LinkText label="Support" onPress={onSupport} />
      <Pressable onPress={onClose} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close" style={styles.copy}>
        <CloseGlyph color={colors.textTertiary} size={18} />
      </Pressable>
    </View>
  );
});

/** One column of the You Pay · Fees · You Receive strip. */
export const SummaryCell = ({
  label,
  value,
  sub,
  tone = 'default',
}: {
  label: string;
  value: string;
  sub: string;
  tone?: 'default' | 'up';
}): React.JSX.Element => (
  <View style={styles.flex}>
    <AppText variant="micro" tone="tertiary" weight="700" uppercase>
      {label}
    </AppText>
    <AppText variant="label" weight="700" tone={tone} numeric numberOfLines={1} adjustsFontSizeToFit>
      {value}
    </AppText>
    <AppText variant="micro" tone="tertiary" numeric numberOfLines={1}>
      {sub}
    </AppText>
  </View>
);

/** A step's own heading inside a wizard. */
export const StepTitle = ({ title, sub }: { title: string; sub: string }): React.JSX.Element => (
  <View>
    <AppText variant="heading" weight="700">
      {title}
    </AppText>
    <AppText variant="caption" tone="tertiary">
      {sub}
    </AppText>
  </View>
);

export const WizardFooter = memo(function WizardFooter({
  first,
  onBack,
  onCancel,
  primaryLabel,
  onPrimary,
  primaryDisabled,
  busy,
  note,
}: {
  first: boolean;
  onBack: () => void;
  onCancel: () => void;
  primaryLabel: string;
  onPrimary: () => void;
  primaryDisabled: boolean;
  busy?: boolean;
  note?: string;
}) {
  const { colors } = useTheme();
  return (
    <View style={[styles.footer, { borderTopColor: colors.border }]}>
      {note ? (
        <View style={styles.footerNote}>
          <AppText variant="caption" tone="tertiary" style={styles.center}>
            {note}
          </AppText>
        </View>
      ) : null}
      <View style={styles.footerRow}>
        <Button
          label={first ? 'Cancel' : '← Back'}
          variant="secondary"
          onPress={first ? onCancel : onBack}
          disabled={busy}
          style={styles.footerBack}
        />
        <Button
          label={primaryLabel}
          onPress={onPrimary}
          disabled={primaryDisabled || busy}
          loading={busy}
          style={styles.flex}
        />
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  shrink: { flexShrink: 1 },
  inline: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  center: { textAlign: 'center' },
  mono: { fontVariant: ['tabular-nums'] },

  card: {
    borderRadius: 14,
    padding: spacing.xl,
    gap: spacing.lg,
  },
  viewTitle: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md },
  subtitle: { marginTop: 2 },
  cardHeader: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  iconBadge: { alignItems: 'center', justifyContent: 'center' },
  tag: { paddingHorizontal: spacing.sm, paddingVertical: 2, borderRadius: radius.pill, alignSelf: 'flex-start' },

  stepWrap: { gap: spacing.md, alignItems: 'center' },
  stepRow: { flexDirection: 'row', alignItems: 'center', alignSelf: 'stretch' },
  stepDot: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepLine: { flex: 1, borderTopWidth: 1, borderStyle: 'dashed', marginHorizontal: spacing.xs },

  radio: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  choice: {
    borderWidth: 1.5,
    borderRadius: 12,
    padding: spacing.lg,
    gap: spacing.md,
  },
  choiceTop: { flexDirection: 'row', alignItems: 'center', gap: spacing.lg },

  fieldWrap: { gap: spacing.xs },
  select: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: spacing.lg,
    height: 44,
  },
  selectCompact: { height: 32, paddingHorizontal: spacing.md, borderRadius: radius.md, minWidth: 76 },
  optionList: { gap: 2 },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.lg,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.lg,
    borderRadius: radius.lg,
  },

  presets: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  preset: {
    flexGrow: 1,
    minWidth: 64,
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    borderWidth: 1.5,
    borderRadius: 10,
  },

  input: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: spacing.lg,
    minHeight: 44,
  },
  inputText: { flex: 1, fontSize: fontSize.medium, paddingVertical: spacing.md },

  amount: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    borderWidth: 1.5,
    borderRadius: 12,
    paddingLeft: spacing.lg,
    paddingRight: spacing.sm,
    minHeight: 56,
  },
  amountText: { flex: 1, fontSize: fontSize.xl, fontWeight: '700', fontVariant: ['tabular-nums'], paddingVertical: spacing.md },
  amountCcy: { minWidth: 84 },
  ccyStatic: { paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderRadius: radius.md },

  notice: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    padding: spacing.lg,
    borderRadius: 10,
  },
  kv: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: spacing.lg },
  kvValue: { flexShrink: 1, textAlign: 'right' },

  tile: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    padding: spacing.lg,
    gap: 2,
  },
  grid: { gap: spacing.md },
  gridRow: { flexDirection: 'row', gap: spacing.md },

  copy: { padding: 4 },
  wizardHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },

  footer:{ borderTopWidth: StyleSheet.hairlineWidth, paddingTop: spacing.lg, gap: spacing.md },
  footerNote: { alignItems: 'center' },
  footerRow: { flexDirection: 'row', gap: spacing.md },
  footerBack: { minWidth: 96 },
});
