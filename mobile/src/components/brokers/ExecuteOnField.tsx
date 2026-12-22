import React, { memo, useCallback, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { BrokerLogo } from '@/components/brokers/BrokerLogo';
import { Sheet } from '@/components/common/Sheet';
import { AppText } from '@/components/common/Text';
import { fontSize, radius, spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import {
  brokerOptionNote,
  type BrokerRoute,
  type SymbolAtBroker,
} from '@/utils/brokerRouting';

interface Props {
  /** Every broker this order could go to, default first. Never empty here. */
  routes: readonly BrokerRoute[];
  /** The broker the field describes: the trader's pick, else the default. */
  current: BrokerRoute;
  /** True when the order is going to `current`, false for the platform. */
  toBroker: boolean;
  /** The selected platform account is a practice one — wording only. */
  demo: boolean;
  symbolAtBroker: SymbolAtBroker;
  symbol: string;
  onPlatform: () => void;
  onBroker: (code: string) => void;
}

/**
 * "Execute on" — the web order form's destination dropdown, as a field that
 * opens a sheet.
 *
 * A dropdown rather than a row of segments for the reason the web gives: the
 * list is as long as the number of brokers that serve this instrument, which
 * is not known until it loads, and two segments side by side could only ever
 * show one of them.
 *
 * The platform wallet is always the first entry and is what an untouched
 * ticket sends. A real brokerage account never sits at the top of a list a
 * thumb lands on first.
 */
export const ExecuteOnField = memo(function ExecuteOnField({
  routes,
  current,
  toBroker,
  demo,
  symbolAtBroker,
  symbol,
  onPlatform,
  onBroker,
}: Props) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);

  const platformDetail = demo ? 'Demo balance' : 'Your platform balance';
  const noteFor = (route: BrokerRoute): string =>
    brokerOptionNote({ route, isCurrent: route.broker === current.broker, symbolAtBroker, symbol });

  // What the closed field reads, exactly as the web select renders its
  // chosen option: "Platform wallet · Your platform balance" or "Dhan · …".
  const chosen = toBroker
    ? `${current.name} · ${noteFor(current)}`
    : `Platform wallet · ${platformDetail}`;

  const choosePlatform = useCallback(() => {
    setOpen(false);
    onPlatform();
  }, [onPlatform]);

  const chooseBroker = useCallback(
    (code: string) => {
      setOpen(false);
      onBroker(code);
    },
    [onBroker],
  );

  return (
    <View style={styles.field}>
      <AppText variant="micro" tone="tertiary" uppercase>
        Execute on
      </AppText>

      <Pressable
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={`Where this order executes: ${chosen}. Tap to change.`}
        style={({ pressed }) => [
          styles.trigger,
          {
            // The web draws the chosen-broker border in its buy colour; the
            // field has to look different the moment real money is the target.
            borderColor: toBroker ? colors.up : colors.border,
            borderWidth: toBroker ? 1 : StyleSheet.hairlineWidth,
            backgroundColor: colors.surface,
            opacity: pressed ? 0.7 : 1,
          },
        ]}
      >
        {toBroker ? (
          <BrokerLogo code={current.broker} name={current.name} website={current.website} size={22} />
        ) : null}
        <AppText style={styles.triggerText} weight="500" numberOfLines={1}>
          {chosen}
        </AppText>
        <AppText tone="tertiary" style={styles.chevron}>
          ▾
        </AppText>
      </Pressable>

      <Sheet
        visible={open}
        onClose={() => setOpen(false)}
        title="Execute on"
        subtitle={`Where this ${symbol} order is placed`}
      >
        <Option
          title="Platform wallet"
          detail={platformDetail}
          selected={!toBroker}
          onPress={choosePlatform}
        />
        {routes.map((route) => (
          <Option
            key={route.broker}
            title={route.name}
            detail={noteFor(route)}
            selected={toBroker && route.broker === current.broker}
            // Known not to list this symbol. The web leaves it pickable and
            // then flips the order back to the platform with a notice; a
            // choice that can only bounce is better not offered.
            disabled={route.broker === current.broker && symbolAtBroker === 'missing'}
            onPress={() => chooseBroker(route.broker)}
            logo={
              <BrokerLogo code={route.broker} name={route.name} website={route.website} size={36} />
            }
          />
        ))}
      </Sheet>
    </View>
  );
});

const Option = memo(function Option({
  title,
  detail,
  selected,
  disabled = false,
  onPress,
  logo,
}: {
  title: string;
  detail: string;
  selected: boolean;
  disabled?: boolean;
  onPress: () => void;
  logo?: React.ReactNode;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ selected, disabled }}
      accessibilityLabel={`${title}, ${detail}`}
      style={({ pressed }) => [
        styles.option,
        {
          borderColor: selected ? colors.accent : colors.border,
          backgroundColor: selected ? colors.accentSoft : colors.surface,
          opacity: disabled ? 0.45 : pressed ? 0.7 : 1,
        },
      ]}
    >
      {logo ?? (
        <View style={[styles.walletMark, { backgroundColor: colors.surfaceSunken, borderColor: colors.border }]}>
          <AppText weight="700" tone="secondary" style={styles.walletMarkText}>
            P
          </AppText>
        </View>
      )}
      <View style={styles.optionText}>
        <AppText weight="600" style={styles.optionTitle} numberOfLines={1}>
          {title}
        </AppText>
        <AppText tone="secondary" style={styles.optionDetail} numberOfLines={1}>
          {detail}
        </AppText>
      </View>
      {selected ? (
        <AppText tone="accent" weight="700" style={styles.check}>
          ✓
        </AppText>
      ) : null}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  field: { gap: spacing.xs },
  trigger: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    borderRadius: radius.md,
    paddingHorizontal: spacing.lg,
    minHeight: 44,
  },
  triggerText: { flex: 1, fontSize: fontSize.medium },
  chevron: { fontSize: fontSize.medium },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.lg,
    borderWidth: 1,
    borderRadius: radius.lg,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  walletMark: {
    width: 36,
    height: 36,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  walletMarkText: { fontSize: fontSize.large },
  optionText: { flex: 1, gap: 2 },
  optionTitle: { fontSize: fontSize.large },
  optionDetail: { fontSize: fontSize.body },
  check: { fontSize: fontSize.large },
});
