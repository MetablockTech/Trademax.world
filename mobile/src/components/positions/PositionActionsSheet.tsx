import React, { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Button } from '@/components/common/Button';
import { NumericField, Segmented } from '@/components/common/Controls';
import { Banner } from '@/components/common/Feedback';
import { Sheet, SheetRow } from '@/components/common/Sheet';
import { AppText } from '@/components/common/Text';
import { spacing } from '@/constants/theme';
import { ORDER_SIDE } from '@/constants/trading';
import { useLivePnl } from '@/hooks/useLivePnl';
import { useTheme } from '@/hooks/useTheme';
import type { Instrument } from '@/types/market';
import type { Position } from '@/types/trading';
import { isPositiveDecimal, toNumber } from '@/utils/decimal';
import { isNormalisedError } from '@/utils/errors';
import { formatMoney, formatPrice, formatSignedMoney, positionTitle } from '@/utils/format';

type Mode = 'close' | 'modify' | 'partial';

interface Props {
  position: Position | null;
  instrument: Instrument | undefined;
  currency: string;
  visible: boolean;
  onClose: () => void;
  onClosePosition: (positionId: string, quantity?: string) => Promise<void>;
  onModify: (positionId: string, changes: { stopLoss?: string | null; takeProfit?: string | null }) => Promise<void>;
  busy?: boolean;
}

const MODE_OPTIONS: readonly { value: Mode; label: string }[] = [
  { value: 'close', label: 'Close' },
  { value: 'partial', label: 'Partial' },
  { value: 'modify', label: 'SL / TP' },
];

/**
 * Position actions.
 *
 * ── WHY THIS IS A SHEET AND NOT A SWIPE ACTION (spec 8) ───────────────
 * Closing a position is irreversible and costs real money. Swipe-to-close
 * puts that one careless thumb-drag away, on a list the trader scrolls
 * constantly while prices move.
 *
 * So the destructive path is: tap the row, pick the action, see the
 * figures, confirm. Swipe is reserved for reversible things; a close is
 * never one tap and never accidental.
 * ──────────────────────────────────────────────────────────────────────
 */
export const PositionActionsSheet = memo(function PositionActionsSheet({
  position,
  instrument,
  currency,
  visible,
  onClose,
  onClosePosition,
  onModify,
  busy = false,
}: Props) {
  const { colors } = useTheme();
  const [mode, setMode] = useState<Mode>('close');
  const [partialVolume, setPartialVolume] = useState('');
  const [stopLoss, setStopLoss] = useState('');
  const [takeProfit, setTakeProfit] = useState('');
  const [error, setError] = useState<string | null>(null);

  // Reset to the position's own values each time the sheet opens, so the
  // fields never carry another position's levels.
  useEffect(() => {
    if (!visible || !position) return;
    setMode('close');
    setError(null);
    setStopLoss(position.stopLoss ?? '');
    setTakeProfit(position.takeProfit ?? '');
    const half = toNumber(position.quantity) / 2;
    setPartialVolume(half > 0 ? half.toFixed(instrument?.quantityPrecision ?? 2) : '');
  }, [visible, position, instrument?.quantityPrecision]);

  const precision = instrument?.pricePrecision ?? 2;

  const partialError = useMemo(() => {
    if (mode !== 'partial' || !position) return null;
    if (!isPositiveDecimal(partialVolume)) return 'Enter a volume greater than zero.';
    if (toNumber(partialVolume) >= toNumber(position.quantity)) {
      return 'Partial volume must be less than the open volume. Use Close for the full position.';
    }
    if (instrument && toNumber(partialVolume) < toNumber(instrument.minOrderSize)) {
      return `Minimum volume is ${instrument.minOrderSize}.`;
    }
    return null;
  }, [mode, position, partialVolume, instrument]);

  const handleConfirm = useCallback(async () => {
    if (!position) return;
    setError(null);
    try {
      if (mode === 'close') {
        await onClosePosition(position.id);
      } else if (mode === 'partial') {
        if (partialError) return;
        await onClosePosition(position.id, partialVolume);
      } else {
        await onModify(position.id, {
          // An emptied field clears the level rather than leaving the old
          // one in place, which is what the trader means by deleting it.
          stopLoss: stopLoss === '' ? null : stopLoss,
          takeProfit: takeProfit === '' ? null : takeProfit,
        });
      }
      onClose();
    } catch (err) {
      setError(
        isNormalisedError(err)
          ? err.message
          : 'Unable to complete that action. Please try again.',
      );
    }
  }, [position, mode, partialError, partialVolume, stopLoss, takeProfit, onClosePosition, onModify, onClose]);

  if (!position) return null;

  return (
    <PositionSheetBody
      position={position}
      instrument={instrument}
      currency={currency}
      visible={visible}
      onClose={onClose}
      mode={mode}
      setMode={setMode}
      partialVolume={partialVolume}
      setPartialVolume={setPartialVolume}
      partialError={partialError}
      stopLoss={stopLoss}
      setStopLoss={setStopLoss}
      takeProfit={takeProfit}
      setTakeProfit={setTakeProfit}
      error={error}
      busy={busy}
      precision={precision}
      onConfirm={handleConfirm}
      dangerColor={colors.danger}
    />
  );
});

interface BodyProps {
  position: Position;
  instrument: Instrument | undefined;
  currency: string;
  visible: boolean;
  onClose: () => void;
  mode: Mode;
  setMode: (mode: Mode) => void;
  partialVolume: string;
  setPartialVolume: (value: string) => void;
  partialError: string | null;
  stopLoss: string;
  setStopLoss: (value: string) => void;
  takeProfit: string;
  setTakeProfit: (value: string) => void;
  error: string | null;
  busy: boolean;
  precision: number;
  onConfirm: () => void;
  dangerColor: string;
}

/** Split out so the live P&L hook runs only with a real position. */
const PositionSheetBody = ({
  position,
  instrument,
  currency,
  visible,
  onClose,
  mode,
  setMode,
  partialVolume,
  setPartialVolume,
  partialError,
  stopLoss,
  setStopLoss,
  takeProfit,
  setTakeProfit,
  error,
  busy,
  precision,
  onConfirm,
}: BodyProps): React.JSX.Element => {
  const pnl = useLivePnl(position);
  const isBuy = position.side === ORDER_SIDE.BUY;
  const pnlTone = pnl.value > 0 ? 'up' : pnl.value < 0 ? 'down' : 'secondary';

  const confirmLabel =
    mode === 'close' ? 'Close position' : mode === 'partial' ? 'Close part' : 'Save levels';

  const disabled = busy || (mode === 'partial' && partialError !== null);

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title={positionTitle(
        position.symbol,
        position.side,
        position.quantity,
        instrument?.quantityPrecision ?? 2,
      )}
      subtitle={`Opened at ${formatPrice(position.entryPrice, precision)}`}
      footer={
        <>
          <Button label="Cancel" onPress={onClose} variant="secondary" style={styles.flex} />
          <Button
            label={confirmLabel}
            onPress={onConfirm}
            variant={mode === 'modify' ? 'primary' : 'danger'}
            loading={busy}
            disabled={disabled}
            style={styles.flex}
            haptic
          />
        </>
      }
    >
      {error ? <Banner message={error} tone="danger" /> : null}

      <SheetRow
        label="Floating P&L"
        value={formatSignedMoney(pnl.value, currency)}
        tone={pnlTone}
        emphasis
      />
      <SheetRow
        label="Current price"
        value={formatPrice(pnl.markPrice, precision)}
        tone={isBuy ? 'up' : 'down'}
      />
      <SheetRow label="Used margin" value={formatMoney(position.margin, currency)} />
      <SheetRow label="Swap" value={formatMoney(position.swap, currency)} />
      <SheetRow label="Position ID" value={position.id.slice(-10)} />

      <View style={styles.modeRow}>
        <Segmented options={MODE_OPTIONS} value={mode} onChange={setMode} />
      </View>

      {mode === 'partial' ? (
        <NumericField
          label="Volume to close"
          value={partialVolume}
          onChange={setPartialVolume}
          error={partialError}
          hint={`Open volume ${position.quantity}`}
          suffix="lots"
        />
      ) : null}

      {mode === 'modify' ? (
        <View style={styles.levelsRow}>
          <View style={styles.flex}>
            <NumericField
              label="Stop loss"
              value={stopLoss}
              onChange={setStopLoss}
              placeholder="Not set"
            />
          </View>
          <View style={styles.flex}>
            <NumericField
              label="Take profit"
              value={takeProfit}
              onChange={setTakeProfit}
              placeholder="Not set"
            />
          </View>
        </View>
      ) : null}

      {mode === 'close' ? (
        <AppText variant="caption" tone="tertiary" style={styles.note}>
          The position closes at the next available market price. Your broker confirms the final
          fill.
        </AppText>
      ) : null}
    </Sheet>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1 },
  modeRow: { marginTop: spacing.md },
  levelsRow: { flexDirection: 'row', gap: spacing.lg },
  note: { textAlign: 'center', marginTop: spacing.sm },
});
