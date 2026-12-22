import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useState } from 'react';
import { Image, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { newsApi } from '@/api/cms.api';
import { IconButton } from '@/components/common/Button';
import { EmptyState, ErrorView, LoadingView } from '@/components/common/Feedback';
import { HtmlContent } from '@/components/common/HtmlContent';
import { BackIcon } from '@/components/common/MenuIcons';
import { Header, Screen } from '@/components/common/Screen';
import { AppText } from '@/components/common/Text';
import { ENV } from '@/constants/env';
import { radius, spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import type { MoreStackParamList } from '@/navigation/types';
import { useWebLinkHandler } from '@/navigation/useWebLinkHandler';
import type { NormalisedError } from '@/types/api';
import type { NewsArticle } from '@/types/cms';
import { isNormalisedError, normaliseError } from '@/utils/errors';
import { formatDate } from '@/utils/format';
import { resolveMediaUrl } from '@/utils/htmlParse';

type Props = NativeStackScreenProps<MoreStackParamList, 'NewsArticle'>;

/**
 * One article: category, date and author,
 * the title, the featured image, the excerpt, the body and its tags.
 *
 * The body is the admin's HTML, drawn natively by HtmlContent (no WebView);
 * a link in it to a page this app has opens that screen.
 */
export const NewsArticleScreen = ({ navigation, route }: Props): React.JSX.Element => {
  const { colors } = useTheme();
  const onInternalLink = useWebLinkHandler();
  const { slug } = route.params;

  const [article, setArticle] = useState<NewsArticle | null>(null);
  const [state, setState] = useState<'loading' | 'ok' | 'notfound' | 'error'>('loading');
  const [error, setError] = useState<NormalisedError | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      const a = await newsApi.article(slug);
      setArticle(a);
      setState(a ? 'ok' : 'notfound');
    } catch (e) {
      const err = isNormalisedError(e) ? e : normaliseError(e, 'news.article');
      // 404 is the web's "Article not found"; anything else can be retried.
      if (err.status === 404) setState('notfound');
      else {
        setError(err);
        setState((s) => (s === 'ok' ? s : 'error'));
      }
    } finally {
      setRefreshing(false);
    }
  }, [slug]);

  useEffect(() => {
    setState('loading');
    void load();
  }, [load]);

  const image = resolveMediaUrl(article?.featuredImageUrl, ENV.webOrigin);

  return (
    <Screen sunken edges={['top']}>
      <Header
        title="News"
        left={
          <IconButton onPress={navigation.goBack} accessibilityLabel="Back">
            <BackIcon />
          </IconButton>
        }
      />

      {state === 'loading' ? (
        <LoadingView label="Loading article" />
      ) : state === 'notfound' ? (
        <EmptyState
          title="Article not found"
          message="It may have been unpublished."
          actionLabel="All news"
          onAction={() => navigation.navigate('News')}
        />
      ) : state === 'error' && error ? (
        <ErrorView error={error} onRetry={() => void load()} />
      ) : article ? (
        <ScrollView
          contentContainerStyle={styles.content}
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
          <View style={styles.meta}>
            <View style={[styles.badge, { backgroundColor: colors.accentSoft }]}>
              <AppText variant="micro" tone="accent" weight="700">
                {article.category}
              </AppText>
            </View>
            {article.publishDate ? (
              <AppText variant="caption" tone="tertiary">
                {formatDate(article.publishDate)}
              </AppText>
            ) : null}
            {article.author ? (
              <AppText variant="caption" tone="tertiary">
                · By {article.author}
              </AppText>
            ) : null}
          </View>

          <AppText variant="title" weight="700">
            {article.title}
          </AppText>

          {image ? (
            <Image
              source={{ uri: image }}
              style={[styles.image, { borderColor: colors.border }]}
              resizeMode="cover"
              accessibilityLabel={article.title}
            />
          ) : null}

          {article.excerpt ? (
            <AppText variant="body" tone="secondary" style={styles.excerpt}>
              {article.excerpt}
            </AppText>
          ) : null}

          <HtmlContent html={article.content} onInternalLink={onInternalLink} size={15} testID="news-body" />

          {article.tags.length ? (
            <View style={[styles.tags, { borderTopColor: colors.border }]}>
              {article.tags.map((t) => (
                <View key={t} style={[styles.tag, { backgroundColor: colors.surface }]}>
                  <AppText variant="micro" tone="tertiary">
                    {`#${t}`}
                  </AppText>
                </View>
              ))}
            </View>
          ) : null}
        </ScrollView>
      ) : null}
    </Screen>
  );
};

const styles = StyleSheet.create({
  content: { padding: spacing.xl, gap: spacing.md, paddingBottom: spacing.xxl * 2 },
  meta: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: spacing.sm },
  badge: { paddingHorizontal: spacing.sm, paddingVertical: 2, borderRadius: 999 },
  image: {
    width: '100%',
    aspectRatio: 16 / 9,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  excerpt: { fontSize: 16, lineHeight: 23 },
  tags: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    marginTop: spacing.lg,
    paddingTop: spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  tag: { paddingHorizontal: spacing.sm, paddingVertical: 3, borderRadius: radius.sm },
});
