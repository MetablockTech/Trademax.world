import * as Application from 'expo-application';
import React, { useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';

import { helpdeskApi } from '@/api/account.extra.api';
import { Button, Chip } from '@/components/common/Button';
import { TextField } from '@/components/common/Controls';
import { Banner } from '@/components/common/Feedback';
import { KeyboardAvoider } from '@/components/common/KeyboardAvoider';
import { AppText } from '@/components/common/Text';
import { radius, spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import { pickCompressedImage } from '@/services/proofImage';
import { useSiteContentStore } from '@/store/siteContentStore';
import { useToastStore } from '@/store/toastStore';
import type { TicketCategory } from '@/types/account';
import { isNormalisedError, normaliseError } from '@/utils/errors';
import {
  TICKET_ATTACHMENT_MAX_DATA_URL,
  TICKET_CATEGORIES,
  TICKET_LIMITS,
  validateTicket,
} from '@/utils/helpdesk';

/**
 * New ticket — Helpdesk.jsx's form. The category is CHOSEN, never inferred
 * from what was typed (the web once hardcoded SUPPORT, and every ticket
 * arrived as Support whatever it was about).
 *
 * The attachment is an image from the photo library, compressed on the phone
 * as the deposit proof is. A PDF needs a document picker this build does not
 * ship (a native module, so it waits for a new dev build); the web takes both.
 */
export const NewTicketView = ({ onSubmitted, onCancel }: { onSubmitted: () => void; onCancel: () => void }): React.JSX.Element => {
  const { colors } = useTheme();
  // Admin → Service Times.
  const reply = useSiteContentStore((s) => s.serviceTimes.supportReply);
  const showToast = useToastStore((s) => s.show);
  const [category, setCategory] = useState<TicketCategory | null>(null);
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [attachment, setAttachment] = useState<{ dataUrl: string; uri: string; name: string } | null>(null);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const attach = async (): Promise<void> => {
    setAttachError(null);
    const picked = await pickCompressedImage({
      maxDataUrl: TICKET_ATTACHMENT_MAX_DATA_URL,
      tooLargeMessage: 'That image is too large to attach even after compressing. Crop it to what support needs to see.',
      failedMessage: 'Could not read that image. Try another one.',
    });
    if (picked.ok) {
      setAttachment({ dataUrl: picked.image.dataUrl, uri: picked.image.uri, name: `screenshot-${Date.now()}.jpg` });
    } else if (picked.reason !== 'cancelled') {
      setAttachError(picked.message);
    }
  };

  const submit = async (): Promise<void> => {
    if (submitting) return;
    const refusal = validateTicket({ category, subject, message });
    if (refusal || !category) {
      showToast({ tone: 'down', title: refusal ?? 'Please select a category.' });
      return;
    }
    setSubmitting(true);
    try {
      await helpdeskApi.openTicket(
        { category, subject, message, attachment: attachment ? { dataUrl: attachment.dataUrl, name: attachment.name } : null },
        Application.nativeApplicationVersion ?? null,
      );
      showToast({ tone: 'accent', title: "Ticket opened — we'll respond shortly" });
      setCategory(null);
      setSubject('');
      setMessage('');
      setAttachment(null);
      onSubmitted();
    } catch (err) {
      const e = isNormalisedError(err) ? err : normaliseError(err, 'helpdesk.openTicket');
      showToast({ tone: 'down', title: 'Ticket not sent', message: e.message });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <KeyboardAvoider style={styles.flex}>
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <AppText variant="heading" weight="700">
          Open a support ticket
        </AppText>
        <AppText variant="caption" tone="tertiary">
          Describe your issue clearly — include account numbers, error messages, or screenshots if relevant.
        </AppText>

        <View style={styles.group}>
          <AppText variant="caption" tone="secondary" weight="600">
            Category
          </AppText>
          <View style={styles.chips}>
            {TICKET_CATEGORIES.map((c) => (
              <Chip key={c.value} label={c.label} active={category === c.value} onPress={() => setCategory(c.value)} compact />
            ))}
          </View>
          {category ? (
            <AppText variant="micro" tone="tertiary">
              {TICKET_CATEGORIES.find((c) => c.value === category)?.hint}
            </AppText>
          ) : null}
        </View>

        <TextField
          label="Subject"
          value={subject}
          onChange={(v) => setSubject(v.slice(0, TICKET_LIMITS.subjectMax))}
          placeholder="e.g. Withdrawal stuck in PENDING"
        />

        <View style={styles.group}>
          <AppText variant="caption" tone="secondary" weight="600">
            Describe your issue
          </AppText>
          <TextInput
            value={message}
            onChangeText={(v) => setMessage(v.slice(0, TICKET_LIMITS.messageMax))}
            placeholder="What happened? What did you expect? Steps to reproduce?"
            placeholderTextColor={colors.textTertiary}
            multiline
            textAlignVertical="top"
            style={[styles.message, { color: colors.text, backgroundColor: colors.surfaceSunken, borderColor: colors.border }]}
            accessibilityLabel="Describe your issue"
          />
          <AppText variant="micro" tone="tertiary" numeric style={styles.right}>
            {`${TICKET_LIMITS.messageMax - message.length} chars left`}
          </AppText>
        </View>

        <View style={styles.group}>
          <AppText variant="caption" tone="secondary" weight="600">
            Attach a screenshot (optional)
          </AppText>
          {attachment ? (
            <View style={[styles.attachment, { borderColor: colors.border, backgroundColor: colors.surface }]}>
              <Image source={{ uri: attachment.uri }} style={styles.thumb} accessibilityIgnoresInvertColors />
              <AppText variant="caption" tone="secondary" style={styles.flex} numberOfLines={1}>
                {attachment.name}
              </AppText>
              <Pressable accessibilityRole="button" hitSlop={8} onPress={() => setAttachment(null)}>
                <AppText variant="label" tone="down" weight="600">
                  Remove
                </AppText>
              </Pressable>
            </View>
          ) : (
            <Button label="Attach image" variant="secondary" size="sm" onPress={() => void attach()} />
          )}
          {attachError ? <Banner tone="danger" message={attachError} /> : null}
        </View>

        <View style={[styles.note, { borderColor: colors.accent, backgroundColor: colors.accentSoft }]}>
          <AppText variant="caption">
            {`Average first response: ${reply}. Urgent payment issues are prioritised automatically.`}
          </AppText>
        </View>

        <View style={styles.actions}>
          <View style={styles.flex}>
            <Button label="Cancel" variant="secondary" onPress={onCancel} fullWidth disabled={submitting} />
          </View>
          <View style={styles.flex}>
            <Button label={submitting ? 'Submitting…' : 'Submit ticket'} onPress={() => void submit()} fullWidth loading={submitting} />
          </View>
        </View>
      </ScrollView>
    </KeyboardAvoider>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  body: { padding: spacing.xl, gap: spacing.lg },
  group: { gap: spacing.xs },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  message: {
    minHeight: 140,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    padding: spacing.md,
  },
  right: { alignSelf: 'flex-end' },
  attachment: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    padding: spacing.sm,
  },
  thumb: { width: 40, height: 40, borderRadius: 4 },
  note: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, padding: spacing.md },
  actions: { flexDirection: 'row', gap: spacing.md },
});
