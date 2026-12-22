import React, { useCallback, useEffect, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { authApi, type SessionDevice } from '@/api/auth.api';
import { Button } from '@/components/common/Button';
import { Card, SectionTitle } from '@/components/common/Screen';
import { Sheet } from '@/components/common/Sheet';
import { AppText } from '@/components/common/Text';
import { spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import { useToastStore } from '@/store/toastStore';
import { isNormalisedError, normaliseError } from '@/utils/errors';
import { formatDateTime } from '@/utils/format';
import { sessionsSubtitle } from '@/utils/profile';

/**
 * Profile → Devices — Profile.jsx DevicesTab: every signed-in session, each
 * revocable. Revoking asks first, in a sheet, in the web's words: it signs
 * that device out.
 */
export const DevicesView = (): React.JSX.Element => {
  const { colors } = useTheme();
  const showToast = useToastStore((s) => s.show);
  const [devices, setDevices] = useState<SessionDevice[]>([]);
  const [loading, setLoading] = useState(true);
  const [revoking, setRevoking] = useState<SessionDevice | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setDevices(await authApi.devices());
    } catch (err) {
      const e = isNormalisedError(err) ? err : normaliseError(err, 'auth.devices');
      showToast({ tone: 'down', title: 'Sessions not loaded', message: e.message });
    } finally {
      setLoading(false);
    }
  }, [showToast]);
  useEffect(() => {
    void load();
  }, [load]);

  const revoke = async (): Promise<void> => {
    if (!revoking?.id) return;
    setBusy(true);
    try {
      await authApi.revokeDevice(revoking.id);
      showToast({ tone: 'accent', title: 'Session revoked' });
      setRevoking(null);
      await load();
    } catch (err) {
      const e = isNormalisedError(err) ? err : normaliseError(err, 'auth.revokeDevice');
      showToast({ tone: 'down', title: 'Not revoked', message: e.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={false} onRefresh={() => void load()} tintColor={colors.accent} />}
    >
      <SectionTitle>{`Active sessions · ${sessionsSubtitle(loading, devices.length)}`}</SectionTitle>
      <Card padded={false}>
        {!loading && devices.length === 0 ? (
          <AppText variant="body" tone="tertiary" style={styles.empty}>
            No active sessions
          </AppText>
        ) : (
          devices.map((d, i) => (
            <View
              key={d.id ?? `legacy-${i}`}
              style={[styles.row, i > 0 ? { borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth } : null]}
            >
              <View style={styles.flex}>
                <AppText variant="label" weight="700" numberOfLines={2}>
                  {d.deviceInfo}
                </AppText>
                <AppText variant="micro" tone="tertiary">
                  {d.createdAt ? `Signed in ${formatDateTime(d.createdAt)}` : 'Signed in'}
                </AppText>
              </View>
              {d.id ? <Button label="Revoke" variant="ghost" size="sm" onPress={() => setRevoking(d)} /> : null}
            </View>
          ))
        )}
      </Card>

      <Sheet
        visible={revoking !== null}
        onClose={() => setRevoking(null)}
        title="Revoke this session?"
        subtitle={revoking?.deviceInfo}
        footer={
          <View style={styles.footer}>
            <View style={styles.flex}>
              <Button label="Keep it" variant="secondary" fullWidth onPress={() => setRevoking(null)} disabled={busy} />
            </View>
            <View style={styles.flex}>
              <Button label="Revoke" variant="danger" fullWidth onPress={() => void revoke()} loading={busy} />
            </View>
          </View>
        }
      >
        <AppText variant="body" tone="secondary">
          You will be logged out from that device.
        </AppText>
      </Sheet>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  content: { padding: spacing.md, gap: spacing.sm, paddingBottom: spacing.xxl },
  empty: { padding: spacing.xl, textAlign: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
  footer: { flexDirection: 'row', gap: spacing.md },
});
