import React, { memo } from 'react';
import { StyleSheet, View } from 'react-native';

import { radius, spacing } from '@/constants/theme';
import { useConnectionClock, useNow } from '@/hooks/useConnectionClock';
import { useTheme } from '@/hooks/useTheme';
import { BADGE_LABEL, selectBadge, useConnectionStore } from '@/store/connectionStore';
import { formatClock } from '@/utils/format';

import { AppText } from './Text';

/**
 * The connection indicator (spec 14).
 *
 * Small, always visible, and honest. It answers one question the trader
 * would otherwise have to guess at: is the number I am looking at current?
 *
 * When the link is healthy it shows LIVE and nothing else. The moment it
 * is not, it shows the state AND the time of the last data received, so
 * "the price hasn't moved" can be told apart from "the price isn't
 * arriving".
 */
export const ConnectionPill = memo(function ConnectionPill({ compact = false }: { compact?: boolean }) {
  const { colors } = useTheme();
  const badge = useConnectionStore(selectBadge);
  const simulated = useConnectionStore((s) => s.simulated);
  const lastDataAt = useConnectionClock(1000);
  useNow(1000);

  const dotColor =
    badge === 'live' ? colors.up : badge === 'offline' ? colors.down : colors.warning;

  const showStamp = badge !== 'live' && lastDataAt > 0;

  return (
    <View style={styles.wrapper}>
      {/* A dev-only badge so simulated prices can never be mistaken for a
          live market during testing. */}
      {simulated ? (
        <View style={[styles.pill, { backgroundColor: colors.warningSoft }]}>
          <AppText variant="micro" tone="warning" weight="700">
            SIMULATED
          </AppText>
        </View>
      ) : null}

      <View style={[styles.pill, { backgroundColor: colors.surfaceAlt }]}>
        <View style={[styles.dot, { backgroundColor: dotColor }]} />
        <AppText variant="micro" tone={badge === 'live' ? 'secondary' : 'warning'} weight="700">
          {BADGE_LABEL[badge]}
        </AppText>
      </View>

      {showStamp && !compact ? (
        <AppText variant="micro" tone="tertiary" numeric>
          Last updated {formatClock(lastDataAt)}
        </AppText>
      ) : null}
    </View>
  );
});

/**
 * Freshness marker for an individual value.
 *
 * Placed next to a figure that is being shown from the last confirmed
 * state rather than from a live feed.
 */
export const StaleTag = memo(function StaleTag({ label = 'STALE' }: { label?: string }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.tag, { backgroundColor: colors.warningSoft }]}>
      <AppText variant="micro" tone="warning" weight="700">
        {label}
      </AppText>
    </View>
  );
});

/** Marks a figure the client estimated between server updates. */
export const EstimateTag = memo(function EstimateTag() {
  const { colors } = useTheme();
  return (
    <View style={[styles.tag, { backgroundColor: colors.surfaceSunken }]}>
      <AppText variant="micro" tone="tertiary" weight="600">
        EST
      </AppText>
    </View>
  );
});

const styles = StyleSheet.create({
  wrapper: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: 3,
    borderRadius: radius.pill,
  },
  dot: { width: 6, height: 6, borderRadius: 3 },
  tag: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 1,
    borderRadius: radius.sm,
  },
});
