import React, { memo, useEffect, useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';

import { Button } from '@/components/common/Button';
import { ValueRow } from '@/components/common/Screen';
import { Sheet } from '@/components/common/Sheet';
import { AppText } from '@/components/common/Text';
import { spacing } from '@/constants/theme';
import type { Broker } from '@/types/broker';

import { BrokerLogo } from './BrokerLogo';
import { domainOf } from './mtPalette';

const titleCase = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();

interface Props {
  /** The broker to describe, or null for closed. */
  broker: Broker | null;
  /** Whether the trader already has this broker linked. */
  linked: boolean;
  onClose: () => void;
  onConnect: (code: string) => void;
}

/**
 * A broker's details — the (i) on each row of the Brokers screen.
 *
 * MetaTrader puts the company's contact details there so a trader can check
 * a broker before opening an account with it. This shows what the catalogue
 * actually knows: what it trades, how you sign in, whether an order sent
 * there can carry a stop loss, and the broker's own website to research it
 * further.
 */
export const BrokerInfoSheet = memo(function BrokerInfoSheet({
  broker,
  linked,
  onClose,
  onConnect,
}: Props) {
  // Kept after close so the sheet slides away with its content on it.
  const [shown, setShown] = useState<Broker | null>(broker);
  useEffect(() => {
    if (broker) setShown(broker);
  }, [broker]);

  if (!shown) return null;

  const domain = domainOf(shown.website);
  const signIn = shown.authModes.includes('OAUTH')
    ? `Sign in with ${shown.name}`
    : 'Your broker login or API key';

  return (
    <Sheet
      visible={broker !== null}
      onClose={onClose}
      title={shown.name}
      subtitle={domain ?? shown.code}
    >
      <View style={styles.block}>
        <View style={styles.identity}>
          <BrokerLogo code={shown.code} name={shown.name} website={shown.website} size={56} radius={5} />
          <AppText variant="body" tone="secondary" style={styles.flex}>
            {shown.description ?? `Trade through your own ${shown.name} account.`}
          </AppText>
        </View>

        <View>
          <ValueRow
            label="Markets"
            value={shown.markets.length > 0 ? shown.markets.map(titleCase).join(' · ') : '—'}
            dense
          />
          <ValueRow label="Sign in" value={signIn} dense />
          <ValueRow
            label="Stop loss on orders"
            value={shown.capabilities.protectiveStops ? 'Supported' : 'Set it at the broker'}
            dense
          />
          <ValueRow label="Code" value={shown.code} dense />
        </View>

        <AppText variant="caption" tone="tertiary">
          A brokerage may not be regulated in your country. Check {shown.name}&apos;s regulatory
          status before opening an account with it.
        </AppText>

        <View style={styles.actions}>
          <Button
            label={linked ? 'Update login' : `Connect ${shown.name}`}
            onPress={() => {
              onClose();
              onConnect(shown.code);
            }}
            fullWidth
          />
          {shown.website ? (
            <Button
              label={`Open ${domain ?? 'website'}`}
              variant="secondary"
              onPress={() => {
                const site = shown.website;
                if (!site) return;
                // A bare domain opens nothing on Android; give it a scheme.
                void Linking.openURL(/^https?:/i.test(site) ? site : `https://${site}`);
              }}
              fullWidth
            />
          ) : null}
        </View>
      </View>
    </Sheet>
  );
});

const styles = StyleSheet.create({
  block: { gap: spacing.lg },
  identity: { flexDirection: 'row', alignItems: 'center', gap: spacing.lg },
  flex: { flex: 1 },
  actions: { gap: spacing.md },
});
