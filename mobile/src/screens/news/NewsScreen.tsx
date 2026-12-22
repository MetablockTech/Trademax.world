import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Image, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { newsApi } from '@/api/cms.api';
import { Chip } from '@/components/common/Button';
import { DrawerButton } from '@/components/common/DrawerButton';
import { EmptyState, ErrorView, LoadingView } from '@/components/common/Feedback';
import { Header, Screen } from '@/components/common/Screen';
import { SearchField } from '@/components/common/SearchField';
import { AppText } from '@/components/common/Text';
import { ENV } from '@/constants/env';
import { radius, spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import type { MoreStackParamList } from '@/navigation/types';
import type { NormalisedError } from '@/types/api';
import type { NewsArticle } from '@/types/cms';
import { isNormalisedError, normaliseError } from '@/utils/errors';
import { formatDate } from '@/utils/format';
import { resolveMediaUrl } from '@/utils/htmlParse';

type Props = NativeStackScreenProps<MoreStackParamList, 'News'>;

/**
 * Daily News Updates: the admin's articles,
 * newest first, with the search and the category chips.
 *
 * The list scrolls: the next page is read when it nears its end, and
 * appended. Each page is the server's own default page of 12.
 */
export const NewsScreen = ({ navigation }: Props): React.JSX.Element => {
  const { colors } = useTheme();

  const [categories, setCategories] = useState<string[]>([]);
  const [category, setCategory] = useState('');
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');

  const [items, setItems] = useState<NewsArticle[]>([]);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<NormalisedError | null>(null);

  // A slow page-1 answer for an old search must not land on top of the new
  // one's — each load carries a ticket and only the latest may write.
  const ticket = useRef(0);

  useEffect(() => {
    newsApi.categories().then(setCategories).catch(() => undefined);
  }, []);

  const loadFirst = useCallback(async (q: string, cat: string) => {
    const mine = ++ticket.current;
    try {
      const res = await newsApi.list({ page: 1, q, category: cat });
      if (mine !== ticket.current) return;
      setItems(res.items);
      setPage(res.page);
      setPages(res.pages);
      setError(null);
    } catch (e) {
      if (mine !== ticket.current) return;
      setError(isNormalisedError(e) ? e : normaliseError(e, 'news.list'));
    } finally {
      if (mine === ticket.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    setLoading(true);
    void loadFirst(search, category);
  }, [category, loadFirst, search]);

  const loadMore = useCallback(async () => {
    if (loadingMore || loading || page >= pages) return;
    const mine = ticket.current;
    setLoadingMore(true);
    try {
      const res = await newsApi.list({ page: page + 1, q: search, category });
      if (mine !== ticket.current) return;
      // A new article published meanwhile shifts every page by one; never
      // show the same article twice.
      setItems((prev) => {
        const seen = new Set(prev.map((a) => a.id));
        return [...prev, ...res.items.filter((a) => !seen.has(a.id))];
      });
      setPage(res.page);
      setPages(res.pages);
    } catch {
      // The rows already shown stay; scrolling again retries.
    } finally {
      setLoadingMore(false);
    }
  }, [category, loading, loadingMore, page, pages, search]);

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    void loadFirst(search, category);
  }, [category, loadFirst, search]);

  const renderItem = useCallback(
    ({ item }: { item: NewsArticle }) => (
      <NewsCard article={item} onOpen={() => navigation.navigate('NewsArticle', { slug: item.slug })} />
    ),
    [navigation],
  );

  return (
    <Screen sunken edges={['top']}>
      <Header title="News" subtitle="Daily News Updates" left={<DrawerButton />} />

      <View style={styles.controls}>
        <SearchField
          value={query}
          onChange={setQuery}
          placeholder="Search news…"
          onSubmit={(v) => setSearch(v.trim())}
          testID="news-search"
        />
        {categories.length > 0 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
            <Chip label="All" active={!category} onPress={() => setCategory('')} />
            {categories.map((c) => (
              <Chip key={c} label={c} active={category === c} onPress={() => setCategory(c)} />
            ))}
          </ScrollView>
        ) : null}
      </View>

      {loading && items.length === 0 ? (
        <LoadingView label="Loading news" />
      ) : error && items.length === 0 ? (
        <ErrorView error={error} onRetry={onRefresh} />
      ) : (
        <FlatList
          data={items}
          keyExtractor={(a) => a.id}
          renderItem={renderItem}
          contentContainerStyle={items.length === 0 ? styles.emptyList : styles.list}
          onEndReachedThreshold={0.4}
          onEndReached={() => void loadMore()}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} />}
          ListFooterComponent={loadingMore ? <ActivityIndicator style={styles.more} color={colors.accent} /> : null}
          ListEmptyComponent={
            <EmptyState
              title={search || category ? 'No articles match' : 'No news articles yet'}
              message={search || category ? 'Try another search or category.' : undefined}
            />
          }
        />
      )}
    </Screen>
  );
};

/** One article card — image, category and date, title, excerpt, author. */
const NewsCard = ({ article, onOpen }: { article: NewsArticle; onOpen: () => void }): React.JSX.Element => {
  const { colors } = useTheme();
  const image = resolveMediaUrl(article.featuredImageUrl, ENV.webOrigin);
  return (
    <Pressable
      onPress={onOpen}
      android_ripple={{ color: colors.surfaceSunken }}
      style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
      accessibilityRole="button"
      accessibilityLabel={article.title}
    >
      {image ? <Image source={{ uri: image }} style={styles.image} resizeMode="cover" /> : null}
      <View style={styles.cardBody}>
        <View style={styles.meta}>
          <View style={[styles.badge, { backgroundColor: colors.accentSoft }]}>
            <AppText variant="micro" tone="accent" weight="700">
              {article.category}
            </AppText>
          </View>
          {article.publishDate ? (
            <AppText variant="micro" tone="tertiary">
              {formatDate(article.publishDate)}
            </AppText>
          ) : null}
        </View>
        <AppText variant="heading" weight="700" numberOfLines={2}>
          {article.title}
        </AppText>
        {article.excerpt ? (
          <AppText variant="body" tone="secondary" numberOfLines={3}>
            {article.excerpt}
          </AppText>
        ) : null}
        {article.author ? (
          <AppText variant="caption" tone="tertiary">
            By {article.author}
          </AppText>
        ) : null}
      </View>
    </Pressable>
  );
};

const styles = StyleSheet.create({
  controls: { padding: spacing.md, gap: spacing.sm },
  chips: { gap: spacing.xs, paddingRight: spacing.md },
  list: { padding: spacing.md, paddingTop: 0, gap: spacing.md },
  emptyList: { flexGrow: 1 },
  more: { marginVertical: spacing.lg },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, overflow: 'hidden' },
  image: { width: '100%', aspectRatio: 16 / 9 },
  cardBody: { padding: spacing.md, gap: spacing.xs },
  meta: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  badge: { paddingHorizontal: spacing.sm, paddingVertical: 2, borderRadius: 999 },
});
