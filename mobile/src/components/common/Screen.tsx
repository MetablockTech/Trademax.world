import React, { memo, type ReactNode } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { SafeAreaView, type Edge } from 'react-native-safe-area-context';

import { fontSize, spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';

import { AppText } from './Text';

interface ScreenProps {
  children: ReactNode;
  edges?: readonly Edge[];
  style?: StyleProp<ViewStyle>;
  /** Sunken background for list screens; flat surface for detail screens. */
  sunken?: boolean;
}

export const Screen = memo(function Screen({
  children,
  edges = ['top'],
  style,
  sunken = false,
}: ScreenProps) {
  const { colors } = useTheme();
  return (
    <SafeAreaView
      edges={edges}
      style={[styles.screen, { backgroundColor: sunken ? colors.surfaceAlt : colors.bg }, style]}
    >
      {children}
    </SafeAreaView>
  );
});

interface HeaderProps {
  title: string;
  subtitle?: string;
  left?: ReactNode;
  right?: ReactNode;
  /** Kept compact — a terminal spends its vertical space on data. */
  dense?: boolean;
}

export const Header = memo(function Header({ title, subtitle, left, right, dense }: HeaderProps) {
  const { colors } = useTheme();
  return (
    <View
      style={[
        styles.header,
        dense ? styles.headerDense : null,
        { borderBottomColor: colors.border, backgroundColor: colors.surface },
      ]}
    >
      <View style={styles.headerSide}>{left}</View>
      <View style={styles.headerCenter}>
        <AppText variant="heading" numberOfLines={1}>
          {title}
        </AppText>
        {subtitle ? (
          <AppText variant="caption" tone="tertiary" numberOfLines={1}>
            {subtitle}
          </AppText>
        ) : null}
      </View>
      <View style={[styles.headerSide, styles.headerRight]}>{right}</View>
    </View>
  );
});

/** Hairline separator, used between rows instead of card gaps. */
export const Divider = memo(function Divider({ inset = 0 }: { inset?: number }) {
  const { colors } = useTheme();
  return <View style={[styles.divider, { backgroundColor: colors.border, marginLeft: inset }]} />;
});

interface CardProps {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  onPress?: () => void;
  padded?: boolean;
}

/**
 * A flat bordered container, not a floating rounded card.
 *
 * Deliberately restrained (spec 17): heavy radii and drop shadows eat
 * vertical space and push data below the fold, which is the opposite of
 * what a terminal needs.
 */
export const Card = memo(function Card({ children, style, onPress, padded = true }: CardProps) {
  const { colors } = useTheme();
  const content = (
    <View
      style={[
        styles.card,
        padded ? styles.cardPadded : null,
        { backgroundColor: colors.surface, borderColor: colors.border },
        style,
      ]}
    >
      {children}
    </View>
  );

  if (!onPress) return content;
  return (
    <Pressable onPress={onPress} android_ripple={{ color: colors.surfaceSunken }}>
      {content}
    </Pressable>
  );
});

/** Label / value row — the backbone of the account and detail panels. */
interface ValueRowProps {
  label: string;
  value: string;
  valueTone?: 'default' | 'up' | 'down' | 'secondary' | 'warning';
  dense?: boolean;
}

export const ValueRow = memo(function ValueRow({
  label,
  value,
  valueTone = 'default',
  dense = false,
}: ValueRowProps) {
  const { colors } = useTheme();
  return (
    <View style={[styles.valueRow, dense ? styles.valueRowDense : null]}>
      <AppText variant="label" tone="secondary">
        {label}
      </AppText>
      {/* The dotted leader keeps label and value visually paired across a
          wide gap, the way a statement does. */}
      <View style={[styles.leader, { borderBottomColor: colors.border }]} />
      <AppText variant="label" tone={valueTone} numeric weight="600">
        {value}
      </AppText>
    </View>
  );
});

export const SectionTitle = memo(function SectionTitle({ children }: { children: ReactNode }) {
  return (
    <View style={styles.sectionTitle}>
      <AppText variant="micro" tone="tertiary" uppercase>
        {children}
      </AppText>
    </View>
  );
});

interface SectionBandProps {
  title: string;
  /** The figure printed at the right of the band. */
  note?: string;
  /** Colour for the note. Ordinary grey when absent. */
  tint?: string;
}

/**
 * The grey strip that names a group of rows.
 *
 * A terminal separates lists with a band rather than a gap, because a gap
 * says "these are apart" and a band says "everything under me is this".
 * On a screen that stacks positions over orders, or deposits over
 * withdrawals, that difference is the whole navigation.
 */
export const SectionBand = memo(function SectionBand({ title, note, tint }: SectionBandProps) {
  const { colors } = useTheme();
  return (
    <View
      style={[
        styles.band,
        { backgroundColor: colors.surfaceSunken, borderBottomColor: colors.border },
      ]}
    >
      <AppText style={styles.bandTitle} tone="secondary" weight="700" uppercase>
        {title}
      </AppText>
      {note ? (
        <AppText
          style={[styles.bandNote, tint ? { color: tint } : null]}
          tone={tint ? 'default' : 'tertiary'}
          weight={tint ? '700' : '400'}
          numeric
        >
          {note}
        </AppText>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  screen: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    minHeight: 48,
  },
  headerDense: { paddingVertical: spacing.sm, minHeight: 40 },
  headerSide: { minWidth: 64, flexDirection: 'row', alignItems: 'center' },
  headerRight: { justifyContent: 'flex-end' },
  headerCenter: { flex: 1, alignItems: 'center' },
  divider: { height: StyleSheet.hairlineWidth, width: '100%' },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 6 },
  cardPadded: { padding: spacing.lg },
  valueRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: spacing.sm,
    gap: spacing.md,
  },
  valueRowDense: { paddingVertical: spacing.xs },
  leader: { flex: 1, borderBottomWidth: StyleSheet.hairlineWidth, borderStyle: 'dotted' },
  band: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs + 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  bandTitle: { fontSize: fontSize.tiny, letterSpacing: 0.6 },
  bandNote: { fontSize: fontSize.small },
  sectionTitle: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    paddingBottom: spacing.sm,
  },
});
