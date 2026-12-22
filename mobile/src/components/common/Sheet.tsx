import React, { memo, type ReactNode } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { radius, spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';

import { KeyboardAvoider } from './KeyboardAvoider';
import { AppText } from './Text';

interface SheetProps {
  visible: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: ReactNode;
  /** Pinned footer — where confirm / cancel live so they never scroll away. */
  footer?: ReactNode;
  scrollable?: boolean;
}

/**
 * Bottom sheet.
 *
 * Used for every confirmation and edit flow. The footer is OUTSIDE the
 * scroll area on purpose: an order confirmation whose Confirm button can
 * scroll out of reach is how a trader ends up tapping the wrong thing in
 * a hurry.
 */
export const Sheet = memo(function Sheet({
  visible,
  onClose,
  title,
  subtitle,
  children,
  footer,
  scrollable = true,
}: SheetProps) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();

  const body = scrollable ? (
    <ScrollView
      style={styles.body}
      contentContainerStyle={styles.bodyContent}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
    >
      {children}
    </ScrollView>
  ) : (
    <View style={[styles.body, styles.bodyContent]}>{children}</View>
  );

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      {/* The sheet rides up with the keyboard. A Modal is its own window, so
          the screen's avoider cannot reach it, and a sheet with a field in it
          (a watchlist name, an SL price) otherwise has its Save button under
          the keyboard on edge-to-edge Android. With no keyboard this adds
          nothing. */}
      <KeyboardAvoider>
      <View style={[styles.backdrop, { backgroundColor: colors.overlay }]}>
        {/* Tapping the scrim dismisses — but only the scrim, so a mis-tap
            inside the sheet can never close a confirmation. */}
        <Pressable style={styles.scrim} onPress={onClose} accessibilityLabel="Dismiss" />

        <View
          style={[
            styles.sheet,
            { backgroundColor: colors.surface, paddingBottom: insets.bottom + spacing.lg },
          ]}
        >
          <View style={[styles.grabber, { backgroundColor: colors.borderStrong }]} />

          <View style={[styles.header, { borderBottomColor: colors.border }]}>
            <AppText variant="heading">{title}</AppText>
            {subtitle ? (
              <AppText variant="caption" tone="tertiary">
                {subtitle}
              </AppText>
            ) : null}
          </View>

          {body}

          {footer ? (
            <View style={[styles.footer, { borderTopColor: colors.border }]}>{footer}</View>
          ) : null}
        </View>
      </View>
      </KeyboardAvoider>
    </Modal>
  );
});

/** A labelled summary line, used heavily inside confirmation sheets. */
export const SheetRow = memo(function SheetRow({
  label,
  value,
  tone = 'default',
  emphasis = false,
}: {
  label: string;
  value: string;
  tone?: 'default' | 'up' | 'down' | 'secondary' | 'warning';
  emphasis?: boolean;
}) {
  return (
    <View style={styles.sheetRow}>
      <AppText variant="label" tone="secondary">
        {label}
      </AppText>
      <AppText
        variant={emphasis ? 'heading' : 'label'}
        tone={tone}
        numeric
        weight={emphasis ? '600' : '500'}
      >
        {value}
      </AppText>
    </View>
  );
});

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end' },
  scrim: { flex: 1 },
  sheet: {
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    maxHeight: '88%',
  },
  grabber: {
    width: 36,
    height: 4,
    borderRadius: 2,
    alignSelf: 'center',
    marginTop: spacing.md,
  },
  header: {
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.lg,
    paddingBottom: spacing.lg,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 2,
  },
  body: { flexGrow: 0 },
  bodyContent: { paddingHorizontal: spacing.xl, paddingVertical: spacing.lg, gap: spacing.md },
  footer: {
    flexDirection: 'row',
    gap: spacing.md,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.lg,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  sheetRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: spacing.sm,
    gap: spacing.lg,
  },
});
