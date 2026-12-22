import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { cmsApi } from '@/api/cms.api';
import { DrawerButton } from '@/components/common/DrawerButton';
import { EmptyState, ErrorView, LoadingView } from '@/components/common/Feedback';
import { Header, Screen, SectionTitle } from '@/components/common/Screen';
import { AppText } from '@/components/common/Text';
import { spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import type { MoreStackParamList } from '@/navigation/types';
import type { NormalisedError } from '@/types/api';
import type { FooterLink } from '@/types/cms';
import { groupFooterLinks } from '@/utils/cms';
import { isNormalisedError, normaliseError } from '@/utils/errors';

type Props = NativeStackScreenProps<MoreStackParamList, 'Legal'>;

/**
 * Legal & info — the web footer's page links (client CmsFooter): every page
 * the admin ticked "Show in footer", under the admin's column names, in the
 * admin's order. Nothing here is written in the app; a page added in
 * Admin → CMS appears on the next open.
 */
export const LegalScreen = ({ navigation }: Props): React.JSX.Element => {
  const { colors } = useTheme();
  const [links, setLinks] = useState<FooterLink[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<NormalisedError | null>(null);

  const load = useCallback(async () => {
    try {
      setLinks(await cmsApi.footerLinks());
      setError(null);
    } catch (e) {
      setError(isNormalisedError(e) ? e : normaliseError(e, 'cms.footerLinks'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const groups = useMemo(() => groupFooterLinks(links), [links]);

  return (
    <Screen sunken edges={['top']}>
      <Header title="Legal & info" left={<DrawerButton />} />
      {loading && links.length === 0 ? (
        <LoadingView />
      ) : error && links.length === 0 ? (
        <ErrorView error={error} onRetry={() => void load()} />
      ) : links.length === 0 ? (
        <EmptyState title="No pages yet" message="Pages published in the footer will appear here." />
      ) : (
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
          {groups.map((g) => (
            <View key={g.column}>
              <SectionTitle>{g.column}</SectionTitle>
              <View style={[styles.block, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                {g.links.map((l, i) => (
                  <Pressable
                    key={l.slug}
                    onPress={() => navigation.navigate('CmsPage', { slug: l.slug, title: l.label })}
                    android_ripple={{ color: colors.surfaceSunken }}
                    style={[
                      styles.row,
                      i > 0 ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border } : null,
                    ]}
                    accessibilityRole="button"
                  >
                    <AppText variant="label" weight="600" style={styles.rowText}>
                      {l.label}
                    </AppText>
                    <AppText variant="caption" tone="tertiary">
                      ›
                    </AppText>
                  </Pressable>
                ))}
              </View>
            </View>
          ))}
        </ScrollView>
      )}
    </Screen>
  );
};

const styles = StyleSheet.create({
  content: { padding: spacing.md, paddingBottom: spacing.xxl },
  block: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 6, overflow: 'hidden' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.lg,
    gap: spacing.sm,
  },
  rowText: { flex: 1 },
});
