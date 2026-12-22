import React, { useMemo, useState } from 'react';
import { FlatList, Linking, Pressable, StyleSheet, View } from 'react-native';

import { Button } from '@/components/common/Button';
import { TextField } from '@/components/common/Controls';
import { EmptyState, ErrorView, LoadingView } from '@/components/common/Feedback';
import { AppText } from '@/components/common/Text';
import { radius, spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import type { KbArticle } from '@/types/account';
import type { NormalisedError } from '@/types/api';
import { filterKb, kbDestination, type KbDestination } from '@/utils/helpdesk';

/**
 * Knowledge Base — Helpdesk.jsx's FAQ pane. Every article is the admin's
 * (Admin → Knowledge Base); the starter answers the web once hardcoded are
 * among them, editable there like the rest.
 *
 * A video opens in the phone's own player (YouTube / Vimeo app or the
 * browser) instead of an embedded frame: an inline player inside a list that
 * scrolls is a poor way to watch, and the phone has a better one.
 */
export const KnowledgeBaseView = ({
  articles,
  loading,
  error,
  onRetry,
  onOpenTicket,
  onNavigate,
}: {
  articles: readonly KbArticle[];
  loading: boolean;
  error: NormalisedError | null;
  onRetry: () => void;
  onOpenTicket: () => void;
  onNavigate: (to: KbDestination) => void;
}): React.JSX.Element => {
  const [search, setSearch] = useState('');
  const shown = useMemo(() => filterKb(articles, search), [articles, search]);

  if (loading && articles.length === 0) return <LoadingView label="Loading articles" />;
  if (error && articles.length === 0) return <ErrorView error={error} onRetry={onRetry} />;

  return (
    <FlatList
      data={shown}
      keyExtractor={(a) => a.id}
      contentContainerStyle={styles.list}
      keyboardShouldPersistTaps="handled"
      ListHeaderComponent={
        <TextField
          label="Search articles"
          value={search}
          onChange={setSearch}
          placeholder="e.g. margin, withdrawal, KYC"
          autoCapitalize="none"
        />
      }
      renderItem={({ item }) => <KbCard article={item} onNavigate={onNavigate} />}
      ListEmptyComponent={
        <View style={styles.empty}>
          <EmptyState
            title={search.trim() ? `No articles match "${search.trim()}"` : 'No help articles yet'}
            message="Open a ticket and our team will answer you directly."
          />
          <Button label="Open a ticket" onPress={onOpenTicket} size="sm" />
        </View>
      }
    />
  );
};

/** One article; tap to open the answer. Module-level, so typing in the search never remounts it. */
const KbCard = ({ article, onNavigate }: { article: KbArticle; onNavigate: (to: KbDestination) => void }): React.JSX.Element => {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const destination = kbDestination(article.link);
  return (
    <Pressable
      onPress={() => setOpen((o) => !o)}
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
    >
      <View style={styles.cardHead}>
        <View style={styles.flex}>
          <AppText variant="micro" tone="accent" weight="700" style={styles.tag}>
            {article.tag.toUpperCase()}
          </AppText>
          <AppText variant="label" weight="600">
            {article.q}
          </AppText>
        </View>
        <AppText variant="heading" tone="tertiary">
          {open ? '−' : '+'}
        </AppText>
      </View>
      {open ? (
        <View style={[styles.answer, { borderTopColor: colors.border }]}>
          <AppText variant="body" tone="secondary">
            {article.a}
          </AppText>
          {article.videoUrl ? (
            <Pressable
              accessibilityRole="link"
              hitSlop={6}
              onPress={() => void Linking.openURL(article.videoUrl as string).catch(() => undefined)}
            >
              <AppText variant="label" tone="accent" weight="600">
                ▶ Watch video
              </AppText>
            </Pressable>
          ) : null}
          {destination ? (
            <Pressable accessibilityRole="link" hitSlop={6} onPress={() => onNavigate(destination)}>
              <AppText variant="label" tone="accent" weight="600">
                {`Go to ${article.tag} →`}
              </AppText>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </Pressable>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  list: { padding: spacing.md, gap: spacing.sm },
  empty: { alignItems: 'center', gap: spacing.md },
  card: { borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, padding: spacing.lg },
  cardHead: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md },
  tag: { letterSpacing: 0.6, marginBottom: 2 },
  answer: { marginTop: spacing.md, paddingTop: spacing.md, borderTopWidth: StyleSheet.hairlineWidth, gap: spacing.sm },
});
