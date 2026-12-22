import React, { useCallback, useEffect, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { kycApi, type KycDocument } from '@/api/kyc.api';
import { Button, Chip } from '@/components/common/Button';
import { Banner } from '@/components/common/Feedback';
import { Card, SectionTitle } from '@/components/common/Screen';
import { AppText } from '@/components/common/Text';
import { radius, spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import { pickCompressedImage } from '@/services/proofImage';
import { useAuthStore } from '@/store/authStore';
import { useToastStore } from '@/store/toastStore';
import { isNormalisedError, normaliseError } from '@/utils/errors';
import { formatDate } from '@/utils/format';
import {
  KYC_DOC_TYPES,
  KYC_MAX_DATA_URL,
  KYC_STATUS_TEXT,
  effectiveKycStatus,
  kycDocLabel,
  kycRowStatus,
  kycTone,
  type KycDocType,
} from '@/utils/profile';

/**
 * Profile → KYC — Profile.jsx KycTab: the account's verification status and
 * why it was refused, the upload, and every document on file with its own
 * verdict.
 *
 * Uploads are photos from the library, compressed on the phone just enough
 * that an ID stays readable. A PDF needs a document picker this build does
 * not ship (a native module — it waits for a new dev build).
 */
export const KycView = (): React.JSX.Element => {
  const { colors } = useTheme();
  const user = useAuthStore((s) => s.user);
  const refreshUser = useAuthStore((s) => s.restore);
  const showToast = useToastStore((s) => s.show);

  const [docs, setDocs] = useState<KycDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [docType, setDocType] = useState<KycDocType>('ID_FRONT');
  const [uploading, setUploading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setDocs(await kycApi.documents());
    } catch {
      /* the list on screen stays — the web ignores this failure the same way */
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const rawStatus = user?.kycStatus || 'NOT_SUBMITTED';
  const status = effectiveKycStatus(rawStatus, docs);
  const tone = kycTone(status);
  const hex = tone === 'up' ? colors.up : tone === 'down' ? colors.down : tone === 'warning' ? colors.warning : colors.textTertiary;

  const upload = async (): Promise<void> => {
    setNotice(null);
    const picked = await pickCompressedImage({
      maxDataUrl: KYC_MAX_DATA_URL,
      tooLargeMessage: 'That photo is too large even after compressing. Retake it closer to the document.',
      failedMessage: 'Could not read that photo. Try another one.',
    });
    if (!picked.ok) {
      if (picked.reason !== 'cancelled') setNotice(picked.message);
      return;
    }
    setUploading(true);
    try {
      await kycApi.upload({
        docType,
        filename: `${docType.toLowerCase()}-${Date.now()}.jpg`,
        mimeType: picked.image.mimeType,
        dataBase64: picked.image.dataUrl,
      });
      showToast({ tone: 'accent', title: 'Document uploaded' });
      await load();
      // The upload moved the account to PENDING — the status above follows it.
      await refreshUser();
    } catch (err) {
      const e = isNormalisedError(err) ? err : normaliseError(err, 'kyc.upload');
      showToast({ tone: 'down', title: 'Not uploaded', message: e.message });
    } finally {
      setUploading(false);
    }
  };

  return (
    <ScrollView
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={false} onRefresh={() => void load()} tintColor={colors.accent} />}
    >
      <Card style={[styles.status, { borderColor: hex }]}>
        <View style={styles.statusHead}>
          <AppText variant="heading" weight="700">
            KYC Verification
          </AppText>
          <View style={[styles.pill, { borderColor: hex }]}>
            <AppText variant="micro" weight="700" style={{ color: hex }}>
              {status.replace(/_/g, ' ')}
            </AppText>
          </View>
        </View>
        <AppText variant="body" tone="secondary">
          {KYC_STATUS_TEXT[status] ?? ''}
        </AppText>
        {user?.kycRejectionReason ? (
          <AppText variant="body" tone="down">
            {`Rejection reason: ${user.kycRejectionReason}`}
          </AppText>
        ) : null}
      </Card>

      {status === 'APPROVED' ? (
        // Hidden once verified — an approved trader invited to upload has no
        // way to know nobody is waiting for it. An admin who needs another
        // document reopens KYC, which brings this back.
        <Card style={styles.card}>
          <AppText variant="label" weight="700">
            Verification complete
          </AppText>
          <AppText variant="body" tone="secondary">
            There is nothing more to upload. If we need another document we will reopen verification and the upload
            will come back — contact support if you have been asked for one and do not see it here.
          </AppText>
        </Card>
      ) : (
        <>
          <SectionTitle>Upload document</SectionTitle>
          <Card style={styles.card}>
            <AppText variant="caption" tone="secondary">
              Document type
            </AppText>
            <View style={styles.chips}>
              {KYC_DOC_TYPES.map((d) => (
                <Chip key={d.value} label={d.label} active={docType === d.value} onPress={() => setDocType(d.value)} compact />
              ))}
            </View>
            <AppText variant="caption" tone="tertiary">
              A clear photo — all four corners visible, no glare.
            </AppText>
            <Button
              label={uploading ? 'Uploading…' : 'Choose a photo'}
              onPress={() => void upload()}
              loading={uploading}
              disabled={uploading}
            />
            {notice ? <Banner tone="danger" message={notice} /> : null}
          </Card>
        </>
      )}

      <SectionTitle>{`Uploaded documents · ${docs.length}`}</SectionTitle>
      <Card style={styles.card} padded={false}>
        {loading ? (
          <AppText variant="body" tone="tertiary" style={styles.empty}>
            Loading…
          </AppText>
        ) : docs.length === 0 ? (
          <AppText variant="body" tone="tertiary" style={styles.empty}>
            No documents uploaded yet
          </AppText>
        ) : (
          docs.map((d, i) => {
            const rowStatus = kycRowStatus(d.status, rawStatus);
            const rowTone = kycTone(rowStatus);
            const rowHex = rowTone === 'up' ? colors.up : rowTone === 'down' ? colors.down : colors.warning;
            return (
              <View key={d.id || String(i)} style={[styles.doc, i > 0 ? { borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth } : null]}>
                <View style={styles.flex}>
                  <AppText variant="label" weight="700" numberOfLines={1}>
                    {kycDocLabel(d.docType)}
                  </AppText>
                  <AppText variant="micro" tone="tertiary" numberOfLines={1}>
                    {`${d.originalFilename}${d.createdAt ? ` · ${formatDate(d.createdAt)}` : ''}`}
                  </AppText>
                  {rowStatus === 'REJECTED' && d.rejectionReason ? (
                    <AppText variant="caption" tone="down">
                      {d.rejectionReason}
                    </AppText>
                  ) : null}
                </View>
                <AppText variant="micro" weight="700" style={{ color: rowHex }}>
                  {rowStatus}
                </AppText>
              </View>
            );
          })
        )}
      </Card>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  content: { padding: spacing.md, gap: spacing.sm, paddingBottom: spacing.xxl },
  status: { gap: spacing.sm, borderWidth: 1 },
  statusHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' },
  pill: { borderWidth: 1, borderRadius: radius.md, paddingHorizontal: 8, paddingVertical: 2 },
  card: { gap: spacing.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  empty: { padding: spacing.xl, textAlign: 'center' },
  doc: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
});
