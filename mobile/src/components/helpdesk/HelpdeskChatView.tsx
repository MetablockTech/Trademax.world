import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { helpdeskApi } from '@/api/account.extra.api';
import { Banner, EmptyState, LoadingView } from '@/components/common/Feedback';
import { KeyboardAvoider } from '@/components/common/KeyboardAvoider';
import { AppText } from '@/components/common/Text';
import { radius, spacing } from '@/constants/theme';
import { useKeyboard } from '@/hooks/useKeyboard';
import { useTheme } from '@/hooks/useTheme';
import { useAuthStore } from '@/store/authStore';
import type { ChatMessage, Conversation } from '@/types/account';
import type { NormalisedError } from '@/types/api';
import { isNormalisedError, normaliseError } from '@/utils/errors';
import { formatDateTime } from '@/utils/format';

/** How often the thread is re-read while the chat is open. */
const POLL_MS = 8000;

/**
 * Live chat — the Helpdesk's Chat tab (the web's HelpdeskChat, embedded).
 *
 * Polled rather than socket-driven. The app's one socket carries market data
 * and order updates, and putting a support thread on it would mean a chat
 * reconnect could disturb the connection a trader's positions depend on. Eight
 * seconds is fine for support and costs one small request. (The Chat tab's
 * unread badge does listen on `user:chat` — a signal, not the thread.)
 */
export const HelpdeskChatView = (): React.JSX.Element => {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboard();
  const myUserId = useAuthStore((s) => s.user?.id ?? '');

  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<NormalisedError | null>(null);

  const listRef = useRef<FlatList<ChatMessage>>(null);

  const pull = useCallback(
    async (conversationId: string): Promise<void> => {
      try {
        const rows = await helpdeskApi.messages(conversationId, myUserId);
        setMessages(rows);
      } catch (e) {
        // A failed poll is not worth a banner — the thread already on screen is
        // still the last thing support said.
        setError(isNormalisedError(e) ? e : normaliseError(e, 'helpdesk.messages'));
      }
    },
    [myUserId],
  );

  // Open (or find) the conversation once, then poll it.
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | null = null;

    void (async () => {
      try {
        // `myConversation` answers the existing thread; `open` creates one.
        // Tried in that order so re-entering the screen never starts a second.
        const existing = await helpdeskApi.myConversation().catch(() => null);
        const convo = existing ?? (await helpdeskApi.open());
        if (cancelled) return;
        setConversation(convo);
        if (convo) {
          await pull(convo.id);
          timer = setInterval(() => { void pull(convo.id); }, POLL_MS);
        }
      } catch (e) {
        if (!cancelled) setError(isNormalisedError(e) ? e : normaliseError(e, 'helpdesk.open'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
    };
  }, [pull]);

  const onSend = useCallback(async (): Promise<void> => {
    const text = draft.trim();
    if (!text || !conversation || sending) return;
    setSending(true);
    setError(null);
    try {
      await helpdeskApi.send(conversation.id, text);
      // Cleared only AFTER the server took it. Clearing first and failing
      // loses what someone typed, which on a support message can be long.
      setDraft('');
      await pull(conversation.id);
    } catch (e) {
      setError(isNormalisedError(e) ? e : normaliseError(e, 'helpdesk.send'));
    } finally {
      setSending(false);
    }
  }, [conversation, draft, pull, sending]);

  const renderMessage = useCallback(
    ({ item }: { item: ChatMessage }) => (
      <View style={[styles.bubbleRow, item.mine ? styles.bubbleRowMine : null]}>
        <View
          style={[
            styles.bubble,
            {
              backgroundColor: item.mine ? colors.accentSoft : colors.surface,
              borderColor: colors.border,
            },
          ]}
        >
          {!item.mine && item.authorName ? (
            <AppText variant="micro" tone="accent" weight="700">
              {item.authorName}
            </AppText>
          ) : null}
          <AppText variant="body">{item.body}</AppText>
          <AppText variant="micro" tone="tertiary" numeric>
            {formatDateTime(item.createdAt)}
          </AppText>
        </View>
      </View>
    ),
    [colors],
  );

  if (loading) return <LoadingView label="Opening your conversation" />;

  return (
    <>
      {error ? <Banner message={error.message} tone="danger" /> : null}

      <KeyboardAvoider style={styles.flex}>
        {conversation ? (
          <FlatList
            ref={listRef}
            data={messages}
            keyExtractor={(m) => m.id}
            renderItem={renderMessage}
            contentContainerStyle={messages.length === 0 ? styles.emptyList : styles.messages}
            // Newest at the bottom, scrolled to on arrival — a support thread
            // is read from the end.
            onContentSizeChange={() => listRef.current?.scrollToEnd({ animated: false })}
            ListEmptyComponent={
              <EmptyState
                title="No messages yet"
                message="Write below and support will reply here. Replies also arrive while the app is closed."
              />
            }
          />
        ) : (
          <EmptyState
            title="Support is unavailable"
            message="A conversation could not be opened. Try again later, or open a ticket from the New tab."
          />
        )}

        {conversation ? (
          <View
            style={[
              styles.composer,
              {
                borderTopColor: colors.border,
                backgroundColor: colors.surface,
                // The gesture bar sits under this row: `Screen` applies the
                // top inset only, so without this the send button is half on
                // the navigation pill. Dropped while the keyboard is up —
                // the keyboard IS the bottom of the screen then, and the
                // inset would leave a band of empty surface above it.
                paddingBottom: keyboard.visible ? spacing.sm : insets.bottom + spacing.sm,
              },
            ]}
          >
            <TextInput
              value={draft}
              onChangeText={setDraft}
              placeholder="Write a message"
              placeholderTextColor={colors.textTertiary}
              multiline
              style={[
                styles.input,
                { color: colors.text, backgroundColor: colors.surfaceSunken, borderColor: colors.border },
              ]}
            />
            <Pressable
              onPress={() => void onSend()}
              disabled={draft.trim().length === 0 || sending}
              android_ripple={{ color: colors.surfaceSunken, borderless: true }}
              style={[
                styles.send,
                { backgroundColor: colors.accent, opacity: draft.trim().length === 0 || sending ? 0.4 : 1 },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Send"
            >
              <AppText variant="label" tone="onAccent" weight="700">
                ➤
              </AppText>
            </Pressable>
          </View>
        ) : null}
      </KeyboardAvoider>
    </>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1 },
  messages: { padding: spacing.md, gap: spacing.sm },
  emptyList: { flexGrow: 1 },
  bubbleRow: { flexDirection: 'row' },
  bubbleRowMine: { justifyContent: 'flex-end' },
  bubble: {
    maxWidth: '82%',
    padding: spacing.sm,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 2,
  },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: spacing.sm,
    padding: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  input: {
    flex: 1,
    maxHeight: 120,
    minHeight: 40,
    paddingHorizontal: spacing.sm,
    paddingTop: spacing.xs,
    paddingBottom: spacing.xs,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  send: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
