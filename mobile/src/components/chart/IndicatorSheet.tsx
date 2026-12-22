import React, { memo, useCallback, useState } from 'react';
import { Pressable, StyleSheet, Switch, View } from 'react-native';

import { Button } from '@/components/common/Button';
import { NumericField } from '@/components/common/Controls';
import { Sheet } from '@/components/common/Sheet';
import { AppText } from '@/components/common/Text';
import {
  INDICATOR_LIST,
  createInstance,
  describeInstance,
  getIndicator,
  type IndicatorId,
  type IndicatorInstance,
} from '@/charts/indicators';
import { radius, spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';

interface Props {
  visible: boolean;
  onClose: () => void;
  indicators: IndicatorInstance[];
  onChange: (indicators: IndicatorInstance[]) => void;
}

/**
 * Indicator manager (spec 6).
 *
 * Add, remove, enable/disable and reconfigure. Editing a parameter here
 * triggers a full recompute on the chart, which is why the chart defers
 * that work off the interaction frame — the sheet's dismissal animation
 * finishes before the maths starts.
 */
export const IndicatorSheet = memo(function IndicatorSheet({
  visible,
  onClose,
  indicators,
  onChange,
}: Props) {
  const { colors } = useTheme();
  const [editing, setEditing] = useState<string | null>(null);

  const add = useCallback(
    (id: IndicatorId) => {
      onChange([...indicators, createInstance(id)]);
    },
    [indicators, onChange],
  );

  const remove = useCallback(
    (instanceId: string) => {
      onChange(indicators.filter((i) => i.instanceId !== instanceId));
      setEditing((current) => (current === instanceId ? null : current));
    },
    [indicators, onChange],
  );

  const toggle = useCallback(
    (instanceId: string, enabled: boolean) => {
      onChange(
        indicators.map((i) => (i.instanceId === instanceId ? { ...i, enabled } : i)),
      );
    },
    [indicators, onChange],
  );

  const setParam = useCallback(
    (instanceId: string, key: string, value: string) => {
      onChange(
        indicators.map((i) =>
          i.instanceId === instanceId
            ? { ...i, params: { ...i.params, [key]: value === '' ? '' : Number(value) } }
            : i,
        ),
      );
    },
    [indicators, onChange],
  );

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title="Indicators"
      subtitle={`${indicators.filter((i) => i.enabled).length} active`}
      footer={<Button label="Done" onPress={onClose} style={styles.flex} />}
    >
      {indicators.length > 0 ? (
        <View style={styles.section}>
          <AppText variant="micro" tone="tertiary" uppercase>
            On this chart
          </AppText>

          {indicators.map((instance) => {
            const definition = getIndicator(instance.id);
            const isEditing = editing === instance.instanceId;

            return (
              <View
                key={instance.instanceId}
                style={[styles.activeRow, { borderColor: colors.border }]}
              >
                <View style={styles.activeHeader}>
                  <Pressable
                    style={styles.activeTitle}
                    onPress={() => setEditing(isEditing ? null : instance.instanceId)}
                  >
                    <AppText variant="label" weight="600">
                      {describeInstance(instance)}
                    </AppText>
                    <AppText variant="micro" tone="tertiary">
                      {definition.pane === 'overlay' ? 'On price' : 'Separate pane'}
                    </AppText>
                  </Pressable>

                  <Switch
                    value={instance.enabled}
                    onValueChange={(value) => toggle(instance.instanceId, value)}
                    trackColor={{ false: colors.borderStrong, true: colors.accent }}
                    thumbColor={colors.surface}
                  />

                  <Pressable onPress={() => remove(instance.instanceId)} hitSlop={8}>
                    <AppText variant="heading" tone="down">
                      ×
                    </AppText>
                  </Pressable>
                </View>

                {isEditing ? (
                  <View style={styles.params}>
                    {definition.params
                      .filter((spec) => spec.type === 'number')
                      .map((spec) => (
                        <View key={spec.key} style={styles.paramField}>
                          <NumericField
                            label={spec.label}
                            value={String(instance.params[spec.key] ?? spec.default)}
                            onChange={(value) => setParam(instance.instanceId, spec.key, value)}
                            hint={
                              spec.min !== undefined && spec.max !== undefined
                                ? `${spec.min}–${spec.max}`
                                : undefined
                            }
                          />
                        </View>
                      ))}
                  </View>
                ) : null}
              </View>
            );
          })}
        </View>
      ) : null}

      <View style={styles.section}>
        <AppText variant="micro" tone="tertiary" uppercase>
          Add indicator
        </AppText>

        {INDICATOR_LIST.map((definition) => (
          <Pressable
            key={definition.id}
            onPress={() => add(definition.id)}
            style={({ pressed }) => [
              styles.addRow,
              { borderBottomColor: colors.border, opacity: pressed ? 0.6 : 1 },
            ]}
          >
            <View style={styles.addText}>
              <AppText variant="label" weight="500">
                {definition.name}
              </AppText>
              <AppText variant="caption" tone="tertiary">
                {definition.description}
              </AppText>
            </View>
            <AppText variant="heading" tone="accent">
              +
            </AppText>
          </Pressable>
        ))}
      </View>
    </Sheet>
  );
});

const styles = StyleSheet.create({
  flex: { flex: 1 },
  section: { gap: spacing.md, paddingBottom: spacing.md },
  activeRow: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    gap: spacing.md,
  },
  activeHeader: { flexDirection: 'row', alignItems: 'center', gap: spacing.lg },
  activeTitle: { flex: 1, gap: 1 },
  params: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.lg },
  paramField: { flexGrow: 1, minWidth: 110 },
  addRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: spacing.lg,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: spacing.lg,
  },
  addText: { flex: 1, gap: 1 },
});
