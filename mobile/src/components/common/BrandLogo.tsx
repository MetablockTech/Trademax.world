import React, { memo, useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';

import { radius } from '@/constants/theme';
import { useSiteContentStore } from '@/store/siteContentStore';

/**
 * The site's logo — the admin's (Admin → CMS Pages → Footer Settings → logo;
 * a white-label broker's own) when one is set. With none set, or one that
 * fails to load, nothing: the app ships no logo artwork of its own (the
 * bundled one was removed on 2026-11-26), and the brand name the callers
 * print beside it carries the identity.
 *
 * Callers that wrap the logo in spacing ask `useHasBrandLogo()` first, so an
 * absent logo leaves no gap behind.
 */

/** Width ÷ height of each variant's box. The admin's logo is fitted inside it. */
const ASPECT = {
  /** Square, for tight spots. */
  icon: 1,
  /** Mark plus wordmark. */
  full: 624 / 288,
} as const;

export interface BrandLogoProps {
  variant?: keyof typeof ASPECT;
  /** Rendered height in points. The width follows from the variant's aspect. */
  height?: number;
}

/** Whether the site has a logo to show (one set by the admin). */
export const useHasBrandLogo = (): boolean => Boolean(useSiteContentStore((s) => s.brand.logoUrl));

export const BrandLogo = memo(function BrandLogo({
  variant = 'icon',
  height = 36,
}: BrandLogoProps): React.JSX.Element | null {
  const brand = useSiteContentStore((s) => s.brand);
  const [failed, setFailed] = useState<string | null>(null);

  // A logo that failed to load stays hidden until the admin sets another.
  if (!brand.logoUrl || failed === brand.logoUrl) return null;

  const width = Math.round(height * ASPECT[variant]);
  return (
    <View style={[styles.box, { width, height }]} accessibilityRole="image" accessibilityLabel={brand.name}>
      <Image
        source={{ uri: brand.logoUrl }}
        style={styles.fill}
        resizeMode="contain"
        onError={() => setFailed(brand.logoUrl)}
      />
    </View>
  );
});

const styles = StyleSheet.create({
  box: {
    overflow: 'hidden',
    borderRadius: radius.sm,
  },
  fill: { width: '100%', height: '100%' },
});
