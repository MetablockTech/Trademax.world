import React, { memo, useMemo, useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/common/Text';
import { radius } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';

/**
 * A broker's logo, with its initials behind it.
 *
 * ── WHERE THE IMAGE COMES FROM, AND WHY NOT SOMEWHERE EASIER ──────────
 * The catalogue carries no logo — a broker descriptor has `code`, `name`,
 * `website`, `markets` and `capabilities`, and nothing else. So the image
 * has to be derived, and the obvious answer is a favicon aggregator:
 * `google.com/s2/favicons?domain=…` returns a clean 128px icon for almost
 * anything.
 *
 * That is not free. This app talks to ONE host — the platform's own
 * backend. Pointing forty image requests at Google would tell Google that
 * this device is looking at a broker list, and which brokers are on it.
 * For a list of brokerages a trader is choosing between, that is not a
 * detail worth giving away to make a corner look nicer.
 *
 * So the image is fetched from the BROKER'S OWN domain, which the platform
 * already deals with on the trader's behalf. `apple-touch-icon.png` first
 * because it is a real 180px artwork where it exists; `favicon.ico` after,
 * because almost every domain has one.
 *
 * When neither loads — and for several brokers neither will — the initials
 * stay. They are not a placeholder waiting to be replaced: a broker with no
 * usable artwork gets a mark that reads as deliberate rather than as a
 * broken image.
 * ──────────────────────────────────────────────────────────────────────
 */

/** The image candidates for a broker, best quality first. */
const sourcesFor = (website: string | null | undefined): string[] => {
  if (!website) return [];
  try {
    // `new URL` rejects a bare domain, and several descriptors could carry
    // one — a broker list must not lose a logo to a missing scheme.
    const url = new URL(/^https?:/i.test(website) ? website : `https://${website}`);
    const origin = `${url.protocol}//${url.host}`;
    return [`${origin}/apple-touch-icon.png`, `${origin}/favicon.ico`];
  } catch {
    return [];
  }
};

/** Two letters, so a code and a name both give something readable. */
const initialsOf = (code: string, name?: string | null): string => {
  const words = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0]?.[0] ?? ''}${words[1]?.[0] ?? ''}`.toUpperCase();
  }
  return code.replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase();
};

interface Props {
  code: string;
  name?: string | null;
  website?: string | null;
  size?: number;
  /**
   * Corner radius. Defaults to a soft 22% of the size; the Accounts screen
   * passes a small one, because MetaTrader draws broker logos as near-square
   * tiles there.
   */
  radius?: number;
}

export const BrokerLogo = memo(function BrokerLogo({
  code,
  name,
  website,
  size = 48,
  radius: cornerRadius,
}: Props) {
  const { colors } = useTheme();
  const sources = useMemo(() => sourcesFor(website), [website]);
  const corner = cornerRadius ?? size * 0.22;

  /**
   * Which candidate is being tried. Advancing on error rather than giving
   * up means a domain with no apple-touch-icon still gets its favicon —
   * and when the list runs out, the initials are already underneath.
   */
  const [attempt, setAttempt] = useState(0);
  const uri = sources[attempt];

  return (
    <View
      style={[
        styles.box,
        {
          width: size,
          height: size,
          borderRadius: corner,
          backgroundColor: colors.surfaceSunken,
          borderColor: colors.border,
        },
      ]}
    >
      {/* Drawn FIRST and left in place, not swapped out. A logo that fails
          to load then reveals the initials beneath it, with no flash of
          empty box in between. */}
      <AppText
        style={{ fontSize: size * 0.34 }}
        weight="700"
        tone="secondary"
      >
        {initialsOf(code, name)}
      </AppText>

      {uri ? (
        <Image
          source={{ uri }}
          style={[styles.image, { borderRadius: corner }]}
          resizeMode="contain"
          onError={() => setAttempt((n) => n + 1)}
          accessible={false}
        />
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  box: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  image: { ...StyleSheet.absoluteFillObject },
});
