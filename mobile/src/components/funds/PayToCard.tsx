import React, { memo, useCallback, useState } from 'react';
import { ActivityIndicator, Image, Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/common/Text';
import { spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import { pickProofImage, type ProofImage } from '@/services/proofImage';
import type { PaymentRail } from '@/types/wallet';

import { CheckGlyph, CloseGlyph, QrGlyph, ShieldCheckGlyph, UploadGlyph } from './FundsIcons';
import { CopyButton, IconBadge, Notice, TINT, Tag } from './FundsUI';

/**
 * "Pay to these details" — where to send the money for a manual deposit, for
 * the CHOSEN rail only, with a Copy button where the web has one, the admin's
 * note under the rows and the QR code under that.
 */
export const PayToCard = memo(function PayToCard({ rail, label }: { rail: PaymentRail | null; label: string }) {
  const { colors } = useTheme();
  if (!rail || rail.rows.length === 0) {
    return (
      <Notice tone="warning">
        {`Payment details for ${label} aren't set up yet. Please contact support before sending money.`}
      </Notice>
    );
  }
  return (
    <View style={[styles.card, { backgroundColor: colors.surfaceAlt, borderColor: colors.border }]}>
      <View style={styles.head}>
        <IconBadge tint={TINT.blue} size={28}>
          <ShieldCheckGlyph color={TINT.blue} size={14} />
        </IconBadge>
        <AppText variant="label" weight="700" style={styles.flex}>
          Pay to these details
        </AppText>
        <Tag label="Verified" tone="up" />
      </View>
      {rail.rows.map((r) => (
        <View key={`${r.label}:${r.value}`} style={styles.row}>
          <AppText variant="caption" tone="tertiary">
            {r.label}
          </AppText>
          <View style={styles.value}>
            <AppText variant="label" weight="600" numeric selectable numberOfLines={2} style={styles.valueText}>
              {r.value}
            </AppText>
            {r.copy ? <CopyButton value={r.value} label={r.label} /> : null}
          </View>
        </View>
      ))}
      {rail.note ? (
        <View style={[styles.note, { borderTopColor: colors.border }]}>
          <AppText variant="caption" tone="secondary">
            {rail.note}
          </AppText>
        </View>
      ) : null}
      {rail.qr ? (
        <View style={[styles.qr, { borderTopColor: colors.border }]}>
          <Image source={{ uri: rail.qr }} style={[styles.qrImage, { borderColor: colors.border }]} resizeMode="contain" />
          <View style={styles.inline}>
            <QrGlyph color={colors.textTertiary} size={12} />
            <AppText variant="micro" tone="tertiary">
              Scan to pay
            </AppText>
          </View>
        </View>
      ) : null}
    </View>
  );
});

/**
 * The payment screenshot. Picked from the gallery, shrunk to fit the server's
 * cap (services/proofImage), previewed, and removable — the web's drop zone.
 */
export const ProofPicker = memo(function ProofPicker({
  value,
  onChange,
}: {
  value: ProofImage | null;
  onChange: (image: ProofImage | null) => void;
}) {
  const { colors } = useTheme();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pick = useCallback(async () => {
    setBusy(true);
    setError(null);
    const result = await pickProofImage();
    setBusy(false);
    if (result.ok) onChange(result.image);
    else if (result.reason !== 'cancelled') setError(result.message);
  }, [onChange]);

  return (
    <View style={styles.proofWrap}>
      {value ? (
        <View style={[styles.proof, { borderColor: colors.up, backgroundColor: colors.upSoft }]}>
          <Image source={{ uri: value.uri }} style={[styles.preview, { borderColor: colors.border }]} resizeMode="contain" />
          <Pressable
            onPress={() => onChange(null)}
            style={[styles.remove, { backgroundColor: colors.down }]}
            accessibilityRole="button"
            accessibilityLabel="Remove screenshot"
            hitSlop={8}
          >
            <CloseGlyph color="#FFFFFF" size={14} />
          </Pressable>
          <View style={styles.inline}>
            <CheckGlyph color={colors.up} size={12} />
            <AppText variant="caption" tone="up" weight="700">
              Screenshot ready
            </AppText>
          </View>
        </View>
      ) : (
        <Pressable
          onPress={() => void pick()}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel="Upload payment screenshot"
          style={({ pressed }) => [
            styles.proof,
            styles.drop,
            { borderColor: colors.borderStrong, backgroundColor: pressed ? colors.surfaceSunken : colors.surface },
          ]}
        >
          {busy ? (
            <ActivityIndicator color={colors.accent} />
          ) : (
            <IconBadge tint={TINT.indigo} size={52}>
              <UploadGlyph color={TINT.indigo} size={22} />
            </IconBadge>
          )}
          <AppText variant="label" weight="700">
            Tap to upload the payment screenshot
          </AppText>
          <AppText variant="caption" tone="tertiary">
            PNG / JPG · compressed to under 500 KB for you
          </AppText>
        </Pressable>
      )}
      {error ? (
        <AppText variant="caption" tone="down" weight="600">
          {error}
        </AppText>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  inline: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, padding: spacing.lg, gap: spacing.md },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.lg },
  value: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, flexShrink: 1 },
  valueText: { flexShrink: 1, textAlign: 'right' },
  note: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: spacing.md },
  qr: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: spacing.md, alignItems: 'center', gap: spacing.xs },
  qrImage: { width: 140, height: 140, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, backgroundColor: '#FFFFFF' },
  proofWrap: { gap: spacing.sm },
  proof: {
    borderWidth: 1.5,
    borderRadius: 14,
    padding: spacing.xl,
    alignItems: 'center',
    gap: spacing.md,
  },
  drop: { borderStyle: 'dashed' },
  preview: { width: '100%', height: 220, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, backgroundColor: '#FFFFFF' },
  remove: {
    position: 'absolute',
    top: spacing.md,
    right: spacing.md,
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
