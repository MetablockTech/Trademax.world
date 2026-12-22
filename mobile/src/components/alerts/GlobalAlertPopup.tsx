import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Modal, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';

import { globalAlertsApi } from '@/api/alerts.api';
import { Button } from '@/components/common/Button';
import { HtmlContent } from '@/components/common/HtmlContent';
import { AppText } from '@/components/common/Text';
import { radius, spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import { useAuthStore } from '@/store/authStore';
import type { GlobalAlert } from '@/types/alerts';
import { wsManager } from '@/websocket/WebSocketManager';

/** How often the pending list is re-read while the app is open (the web's 60 s). */
const POLL_MS = 60_000;

/**
 * The admin's announcements.
 *
 * A blocking, centred card over everything, one at a time in the server's
 * order (Critical → Warning → Info). It cannot be dismissed by the back
 * button or a tap outside: OK is the only way out, and OK acknowledges it —
 * which is what keeps a one-time announcement from coming back and what an
 * announcement that REQUIRES acknowledgement depends on.
 *
 * Pending announcements are read when the trader signs in, every minute,
 * when the app returns to the foreground, and at once on `alerts:refresh`
 * (an admin just published one). One dismissed this session stays dismissed
 * even if its acknowledgement failed or it repeats — until the next session.
 */
export const GlobalAlertPopup = (): React.JSX.Element | null => {
  const { colors } = useTheme();
  const { height } = useWindowDimensions();
  const signedIn = useAuthStore((s) => !!s.user);
  const [alerts, setAlerts] = useState<GlobalAlert[]>([]);
  const [acking, setAcking] = useState(false);
  const dismissed = useRef(new Set<string>());

  const fetchPending = useCallback(async () => {
    if (!useAuthStore.getState().user) return;
    try {
      setAlerts(await globalAlertsApi.pending());
    } catch {
      /* best-effort — the next poll tries again */
    }
  }, []);

  useEffect(() => {
    if (!signedIn) {
      setAlerts([]);
      dismissed.current = new Set();
      return undefined;
    }
    void fetchPending();
    const poll = setInterval(() => {
      if (AppState.currentState === 'active') void fetchPending();
    }, POLL_MS);
    const foreground = AppState.addEventListener('change', (state) => {
      if (state === 'active') void fetchPending();
    });
    const release = wsManager.subscribe('alerts:refresh', () => void fetchPending());
    return () => {
      clearInterval(poll);
      foreground.remove();
      release();
    };
  }, [signedIn, fetchPending]);

  const visible = alerts.filter((a) => !dismissed.current.has(a.id));
  const current = visible[0];
  if (!current) return null;

  const head = current.priority === 'CRITICAL' ? colors.down : current.priority === 'WARNING' ? colors.warning : colors.accent;
  const label = current.priority === 'CRITICAL' ? 'Critical' : current.priority === 'WARNING' ? 'Warning' : 'Info';

  const ok = async (): Promise<void> => {
    if (acking) return;
    setAcking(true);
    const id = current.id;
    try {
      await globalAlertsApi.acknowledge(id);
    } catch {
      /* still dismissed here — the server will ask again next session */
    }
    dismissed.current.add(id);
    setAlerts((list) => list.filter((a) => a.id !== id));
    setAcking(false);
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => undefined} statusBarTranslucent>
      <View style={[styles.backdrop, { backgroundColor: colors.overlay }]}>
        <View style={[styles.card, { backgroundColor: colors.surface, borderColor: head }]} testID="global-alert">
          <View style={[styles.head, { backgroundColor: head }]}>
            <AppText variant="label" weight="700" style={styles.headText}>
              {label.toUpperCase()}
            </AppText>
            {visible.length > 1 ? (
              <AppText variant="caption" weight="600" style={styles.headText}>
                {`1 of ${visible.length}`}
              </AppText>
            ) : null}
          </View>
          <ScrollView style={{ maxHeight: height * 0.5 }} contentContainerStyle={styles.body}>
            <AppText variant="heading" weight="700">
              {current.title}
            </AppText>
            <HtmlContent html={current.message} testID="global-alert-message" />
          </ScrollView>
          <View style={[styles.foot, { borderTopColor: colors.border }]}>
            <Button label={acking ? 'Please wait…' : 'OK'} onPress={() => void ok()} disabled={acking} />
          </View>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl },
  card: { width: '100%', maxWidth: 420, borderRadius: radius.lg, borderWidth: 2, overflow: 'hidden' },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.xl, paddingVertical: spacing.md },
  headText: { color: '#FFFFFF' },
  body: { padding: spacing.xl, gap: spacing.sm },
  foot: { flexDirection: 'row', justifyContent: 'flex-end', padding: spacing.md, borderTopWidth: StyleSheet.hairlineWidth },
});
