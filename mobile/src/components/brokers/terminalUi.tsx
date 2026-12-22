import React, { type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { Button } from '@/components/common/Button';
import { Sheet } from '@/components/common/Sheet';
import { AppText } from '@/components/common/Text';
import { spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import { closeConfirmText, statusLabel, statusTone } from '@/utils/brokerTerminal';
import { toNumberOrNull } from '@/utils/decimal';
import { EMPTY, formatMoney, groupThousands } from '@/utils/format';

import type { MtInk } from './mtInk';

/**
 * Small pieces the Broker Terminal's Trade and Portfolio views share —
 * drawn in the MetaTrader palette of the Accounts screen they sit in, so the
 * three tabs read as one screen.
 */

/** A titled block on the page — MetaTrader's grouped-list card. */
export const TerminalCard = ({
  ink,
  title,
  subtitle,
  right,
  children,
  testID,
}: {
  ink: MtInk;
  title: string;
  subtitle?: string;
  right?: ReactNode;
  children: ReactNode;
  testID?: string;
}): React.JSX.Element => (
  <View style={[styles.card, { backgroundColor: ink.card }]} testID={testID}>
    <View style={[styles.cardHead, { borderBottomColor: ink.divider }]}>
      <View style={styles.flex}>
        <AppText weight="700" style={[styles.cardTitle, { color: ink.text }]}>
          {title}
        </AppText>
        {subtitle ? (
          <AppText variant="caption" style={{ color: ink.muted }} numberOfLines={2}>
            {subtitle}
          </AppText>
        ) : null}
      </View>
      {right}
    </View>
    {children}
  </View>
);

/** What an order's status MEANS, coloured by how it went (utils/brokerTerminal). */
export const StatusChip = ({ status }: { status: string }): React.JSX.Element => {
  const { colors } = useTheme();
  const tone = statusTone(status);
  const hex =
    tone === 'up' ? colors.up : tone === 'down' ? colors.down : tone === 'muted' ? colors.textTertiary : colors.accent;
  return (
    <View style={[styles.chip, { borderColor: hex }]}>
      <AppText variant="micro" weight="700" style={{ color: hex }}>
        {statusLabel(status)}
      </AppText>
    </View>
  );
};

export const SideTag = ({ side }: { side: string }): React.JSX.Element => {
  const { colors } = useTheme();
  const hex = side === 'BUY' ? colors.up : side === 'SELL' ? colors.down : colors.textTertiary;
  return (
    <AppText variant="micro" weight="700" style={[styles.side, { color: hex, borderColor: hex }]}>
      {side}
    </AppText>
  );
};

/**
 * A broker figure in the broker's own currency. Unknown is a dash, never 0;
 * an unknown CURRENCY prints the bare number — a guessed symbol would be a lie.
 */
export const brokerMoney = (value: string | number | null | undefined, currency: string | null): string => {
  const n = toNumberOrNull(value);
  if (n === null) return EMPTY;
  return currency ? formatMoney(n, currency) : `${n < 0 ? '-' : ''}${groupThousands(Math.abs(n).toFixed(2))}`;
};

/** Signed and coloured — green up, red down, plain at zero. */
export const PnlText = ({
  value,
  currency,
  size = 'label',
}: {
  value: string | number | null | undefined;
  currency: string | null;
  size?: 'label' | 'body' | 'heading';
}): React.JSX.Element => {
  const { colors } = useTheme();
  const n = toNumberOrNull(value);
  const hex = n === null || n === 0 ? colors.text : n > 0 ? colors.up : colors.down;
  return (
    <AppText variant={size} numeric weight="700" style={{ color: hex }}>
      {n === null ? EMPTY : `${n > 0 ? '+' : ''}${brokerMoney(n, currency)}`}
    </AppText>
  );
};

/**
 * The confirm before a broker position is closed. A close is irreversible and
 * costs the spread, so it names side, size and symbol — exactly what a
 * mis-tap gets wrong — and waits for a second, deliberate press. A sheet, as
 * the app's own position close is (PositionActionsSheet), never a dialog.
 */
export const CloseConfirmSheet = ({
  target,
  broker,
  busy,
  onCancel,
  onConfirm,
}: {
  target: { side: string; qty: string; symbol: string } | null;
  broker: string;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}): React.JSX.Element => (
  <Sheet
    visible={target !== null}
    onClose={onCancel}
    title="Close position"
    subtitle={target ? closeConfirmText(target) : undefined}
    footer={
      <View style={styles.sheetFooter}>
        <View style={styles.flex}>
          <Button label="Keep it" variant="secondary" onPress={onCancel} fullWidth disabled={busy} />
        </View>
        <View style={styles.flex}>
          <Button label="Close at market" variant="danger" onPress={onConfirm} fullWidth loading={busy} />
        </View>
      </View>
    }
  >
    <AppText variant="body" tone="secondary">
      {`It closes at the next price ${broker} gives. ${broker} confirms the final figures, and the position leaves this list when it does.`}
    </AppText>
  </Sheet>
);

/** A label over a value, for the funds grid. */
export const Stat = ({ ink, label, value }: { ink: MtInk; label: string; value: string }): React.JSX.Element => (
  <View style={styles.stat}>
    <AppText variant="caption" style={{ color: ink.muted }}>
      {label}
    </AppText>
    <AppText variant="label" numeric weight="700" style={{ color: ink.text }}>
      {value}
    </AppText>
  </View>
);

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  card: { borderRadius: 14, overflow: 'hidden', marginBottom: spacing.md },
  cardHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.lg,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  cardTitle: { fontSize: 16, lineHeight: 21 },
  chip: { alignSelf: 'flex-start', borderWidth: 1, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 1 },
  side: { borderWidth: 1, borderRadius: 4, paddingHorizontal: 5, paddingVertical: 1, overflow: 'hidden' },
  stat: { width: '50%', paddingVertical: spacing.xs, gap: 2 },
  sheetFooter: { flexDirection: 'row', gap: spacing.md },
});
