import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import * as Application from 'expo-application';
import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, TextInput, View } from 'react-native';

import { adaptTicket, helpdeskApi } from '@/api/account.extra.api';
import { Button, Chip } from '@/components/common/Button';
import { TextField } from '@/components/common/Controls';
import { DrawerButton } from '@/components/common/DrawerButton';
import { KeyboardAvoider } from '@/components/common/KeyboardAvoider';
import { Header, Screen, SectionTitle } from '@/components/common/Screen';
import { AppText } from '@/components/common/Text';
import { radius, spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import type { MoreStackParamList } from '@/navigation/types';
import { useToastStore } from '@/store/toastStore';
import type { SupportTicket, TicketCategory } from '@/types/account';
import { isNormalisedError, normaliseError } from '@/utils/errors';
import {
  FEEDBACK_DEFAULT_CATEGORY,
  RATING_TITLES,
  mergeFeedback,
  nextRating,
  ratingStars,
  validateFeedback,
} from '@/utils/feedback';
import { formatDate } from '@/utils/format';
import { TICKET_CATEGORIES, TICKET_LIMITS, ticketStatusLabel, ticketTone } from '@/utils/helpdesk';
import { wsManager } from '@/websocket/WebSocketManager';

type Props = NativeStackScreenProps<MoreStackParamList, 'Feedback'>;

/**
 * Leave Feedback: category, subject, message
 * and an optional 1–5 star rating, then Your Submissions with the team's
 * status and reply, kept live from `user:tickets`.
 *
 * The form sits above the list. The category is kept after a send — the same
 * person often files several of one kind.
 */
export const FeedbackScreen = (_props: Props): React.JSX.Element => {
  const { colors } = useTheme();
  const showToast = useToastStore((s) => s.show);

  const [items, setItems] = useState<SupportTicket[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [category, setCategory] = useState<TicketCategory>(FEEDBACK_DEFAULT_CATEGORY);
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [rating, setRating] = useState(0);
  const [submitting, setSubmitting] = useState(false);

  // A transient failure keeps the previous list (the web's load()).
  const load = useCallback(async () => {
    try {
      setItems(await helpdeskApi.tickets());
    } catch {
      /* keep what is shown */
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(
    () =>
      wsManager.subscribe('user:tickets', (data) => {
        const raw = (data as { ticket?: Record<string, unknown> } | null)?.ticket;
        if (!raw || typeof raw !== 'object') return;
        const ticket = adaptTicket(raw);
        if (ticket.id) setItems((prev) => mergeFeedback(prev, ticket));
      }),
    [],
  );

  const charsLeft = TICKET_LIMITS.messageMax - message.length;

  const submit = async (): Promise<void> => {
    if (submitting) return;
    const refusal = validateFeedback({ subject, message });
    if (refusal) {
      showToast({ tone: 'down', title: refusal });
      return;
    }
    setSubmitting(true);
    try {
      await helpdeskApi.openTicket(
        { category, subject, message, attachment: null, rating, page: '/feedback' },
        Application.nativeApplicationVersion ?? null,
      );
      showToast({ tone: 'accent', title: 'Thanks — feedback received' });
      setSubject('');
      setMessage('');
      setRating(0);
      await load();
    } catch (err) {
      const e = isNormalisedError(err) ? err : normaliseError(err, 'feedback.submit');
      showToast({ tone: 'down', title: 'Feedback not sent', message: e.message });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Screen sunken edges={['top']}>
      <Header title="Leave Feedback" left={<DrawerButton />} />
      <KeyboardAvoider style={styles.flex}>
        <ScrollView
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                void load();
              }}
              tintColor={colors.accent}
            />
          }
        >
          <AppText variant="caption" tone="secondary">
            Tell us what&apos;s working, what isn&apos;t, and what you&apos;d love to see next. We read every
            submission.
          </AppText>

          <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <View style={styles.group}>
              <AppText variant="caption" tone="secondary" weight="600">
                Category
              </AppText>
              <View style={styles.chips}>
                {TICKET_CATEGORIES.map((c) => (
                  <Chip key={c.value} label={c.label} active={category === c.value} onPress={() => setCategory(c.value)} compact />
                ))}
              </View>
              <AppText variant="micro" tone="tertiary">
                {TICKET_CATEGORIES.find((c) => c.value === category)?.hint}
              </AppText>
            </View>

            <TextField
              label="Subject"
              value={subject}
              onChange={(v) => setSubject(v.slice(0, TICKET_LIMITS.subjectMax))}
              placeholder="One-line summary"
            />

            <View style={styles.group}>
              <View style={styles.labelRow}>
                <AppText variant="caption" tone="secondary" weight="600">
                  Message
                </AppText>
                <AppText variant="micro" tone={charsLeft < 0 ? 'down' : 'tertiary'} numeric>
                  {`${charsLeft} chars`}
                </AppText>
              </View>
              <TextInput
                value={message}
                onChangeText={(v) => setMessage(v.slice(0, TICKET_LIMITS.messageMax))}
                placeholder="Steps to reproduce, screenshot links, what you expected vs. saw…"
                placeholderTextColor={colors.textTertiary}
                multiline
                textAlignVertical="top"
                style={[styles.message, { color: colors.text, backgroundColor: colors.surfaceSunken, borderColor: colors.border }]}
                accessibilityLabel="Message"
              />
            </View>

            <View style={styles.group}>
              <AppText variant="caption" tone="secondary" weight="600">
                Overall rating (optional)
              </AppText>
              <View style={styles.stars}>
                {[1, 2, 3, 4, 5].map((n) => (
                  <Pressable
                    key={n}
                    onPress={() => setRating((r) => nextRating(r, n))}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityLabel={`Rate ${n} star${n > 1 ? 's' : ''}`}
                    accessibilityState={{ selected: n <= rating }}
                  >
                    <AppText variant="title" tone={n <= rating ? 'accent' : 'tertiary'}>
                      {n <= rating ? '★' : '☆'}
                    </AppText>
                  </Pressable>
                ))}
                {rating > 0 ? (
                  <AppText variant="caption" tone="tertiary" style={styles.ratingTitle}>
                    {RATING_TITLES[rating]}
                  </AppText>
                ) : null}
                {rating > 0 ? (
                  <Pressable onPress={() => setRating(0)} hitSlop={8} accessibilityRole="button">
                    <AppText variant="caption" tone="secondary">
                      Clear
                    </AppText>
                  </Pressable>
                ) : null}
              </View>
            </View>

            <AppText variant="micro" tone="tertiary">
              We don&apos;t share your message externally. Submissions go to the product team.
            </AppText>
            <Button
              label={submitting ? 'Sending…' : 'Send Feedback'}
              onPress={() => void submit()}
              loading={submitting}
              disabled={charsLeft < 0}
              fullWidth
            />
          </View>

          <SectionTitle>{`Your Submissions${items.length ? ` (${items.length})` : ''}`}</SectionTitle>
          <AppText variant="micro" tone="tertiary" style={styles.listNote}>
            Latest 50 · status updates by team
          </AppText>
          {loading ? (
            <AppText variant="caption" tone="secondary" style={styles.center}>
              Loading…
            </AppText>
          ) : items.length === 0 ? (
            <AppText variant="caption" tone="secondary" style={styles.center}>
              No submissions yet.
            </AppText>
          ) : (
            <View style={[styles.list, { backgroundColor: colors.surface, borderColor: colors.border }]}>
              {items.map((it, i) => (
                <SubmissionRow key={it.id} item={it} first={i === 0} />
              ))}
            </View>
          )}
        </ScrollView>
      </KeyboardAvoider>
    </Screen>
  );
};

const SubmissionRow = ({ item, first }: { item: SupportTicket; first: boolean }): React.JSX.Element => {
  const { colors } = useTheme();
  const tone = ticketTone(item.status);
  const stars = ratingStars(item.rating);
  return (
    <View style={[styles.row, first ? null : { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border }]}>
      <View style={styles.rowHead}>
        <View style={styles.flex}>
          <AppText variant="label" weight="600" numberOfLines={1}>
            {item.subject}
          </AppText>
          <AppText variant="micro" tone="tertiary">
            {[item.createdAt ? formatDate(item.createdAt) : null, item.category, stars || null].filter(Boolean).join(' · ')}
          </AppText>
        </View>
        <AppText variant="micro" tone={tone} weight="700" uppercase>
          {ticketStatusLabel(item.status)}
        </AppText>
      </View>
      {item.adminReply ? (
        <View style={[styles.reply, { borderLeftColor: colors.accent }]}>
          <AppText variant="caption" tone="secondary">
            <AppText variant="caption" tone="accent" weight="700">
              Team:{' '}
            </AppText>
            {item.adminReply}
          </AppText>
        </View>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  body: { padding: spacing.md, gap: spacing.md, paddingBottom: spacing.xxl * 2 },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, padding: spacing.md, gap: spacing.lg },
  group: { gap: spacing.xs },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  labelRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  message: {
    minHeight: 140,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    padding: spacing.md,
  },
  stars: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  ratingTitle: { marginLeft: spacing.xs },
  listNote: { marginTop: -spacing.sm },
  center: { textAlign: 'center', paddingVertical: spacing.xl },
  list: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, overflow: 'hidden' },
  row: { padding: spacing.md, gap: spacing.xs },
  rowHead: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  reply: { borderLeftWidth: 2, paddingLeft: spacing.md, marginTop: spacing.xs },
});
