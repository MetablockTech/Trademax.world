import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useState } from 'react';
import { Image, RefreshControl, ScrollView, StyleSheet } from 'react-native';

import { cmsApi } from '@/api/cms.api';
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
import type { CmsPage } from '@/types/cms';
import { isNormalisedError, normaliseError } from '@/utils/errors';
import { formatDate } from '@/utils/format';
import { resolveMediaUrl } from '@/utils/htmlParse';

type Props = NativeStackScreenProps<MoreStackParamList, 'CmsPage'>;

type PageState = 'loading' | 'ok' | 'notfound' | 'auth' | 'error';

/**
 * One admin page (/page/:slug): terms,
 * privacy, risk disclosure, about… whatever Admin → CMS publishes.
 *
 * Two states besides the page: "Page not found" for a missing or unpublished
 * page, "Members only" when the page is for signed-in readers and the
 * session did not reach the server.
 */
export const CmsPageScreen = ({ navigation, route }: Props): React.JSX.Element => {
  const { colors } = useTheme();
  const onInternalLink = useWebLinkHandler();
  const { slug, title } = route.params;

  const [page, setPage] = useState<CmsPage | null>(null);
  const [state, setState] = useState<PageState>('loading');
  const [error, setError] = useState<NormalisedError | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      const p = await cmsApi.page(slug);
      setPage(p);
      setState(p ? 'ok' : 'notfound');
    } catch (e) {
      const err = isNormalisedError(e) ? e : normaliseError(e, 'cms.page');
      if (err.code === 'AUTH_REQUIRED') setState('auth');
      else if (err.status === 404) setState('notfound');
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

  const image = resolveMediaUrl(page?.featuredImageUrl, ENV.webOrigin);

  return (
    <Screen sunken edges={['top']}>
      <Header
        title={page?.title ?? title ?? 'Page'}
        left={
          <IconButton onPress={navigation.goBack} accessibilityLabel="Back">
            <BackIcon />
          </IconButton>
        }
      />

      {state === 'loading' ? (
        <LoadingView />
      ) : state === 'notfound' ? (
        <EmptyState title="Page not found" message="This page may have been moved or unpublished." />
      ) : state === 'auth' ? (
        <EmptyState title="Members only" message="Please sign in again to view this page." />
      ) : state === 'error' && error ? (
        <ErrorView error={error} onRetry={() => void load()} />
      ) : page ? (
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
          {image ? (
            <Image
              source={{ uri: image }}
              style={[styles.image, { borderColor: colors.border }]}
              resizeMode="cover"
              accessibilityLabel={page.title}
            />
          ) : null}
          <AppText variant="title" weight="700">
            {page.title}
          </AppText>
          {page.updatedAt ? (
            <AppText variant="caption" tone="tertiary">
              Updated {formatDate(page.updatedAt)}
            </AppText>
          ) : null}
          <HtmlContent html={page.content} onInternalLink={onInternalLink} size={15} testID="cms-body" />
        </ScrollView>
      ) : null}
    </Screen>
  );
};

const styles = StyleSheet.create({
  content: { padding: spacing.xl, gap: spacing.md, paddingBottom: spacing.xxl * 2 },
  image: {
    width: '100%',
    aspectRatio: 16 / 9,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
});
