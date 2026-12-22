/**
 * MetaTrader's Accounts / Brokers palette — the pure half, with no React or
 * store imports, so it can be read by tests. `useMtInk` (mtInk.ts) picks the
 * side for the current theme.
 *
 * Explicit rather than theme tokens: the app's dark surfaces are near-black
 * steps tuned for dense quote tables, while MetaTrader sets these screens as
 * clearly lifted grey tiles and bars on a black page, with one link blue. The
 * light palette keeps the same structure so the screens still read in a light
 * theme. Shared by both screens so they cannot drift apart.
 */
export const MT_PALETTE = {
  dark: {
    page: '#000000',
    card: '#2C2C2E',
    cardPressed: '#3A3A3C',
    text: '#FFFFFF',
    muted: '#9D9DA3',
    link: '#4C9AFF',
    icon: '#E5E5EA',
    iconMuted: '#8E8E93',
    divider: '#38383A',
    ribbon: '#636366',
    danger: '#FF6961',
  },
  light: {
    page: '#F2F2F7',
    card: '#FFFFFF',
    cardPressed: '#E5E5EA',
    text: '#0D1117',
    muted: '#6B6B73',
    link: '#1E63E9',
    icon: '#1C1C1E',
    iconMuted: '#8E8E93',
    divider: '#D1D1D6',
    ribbon: '#8E8E93',
    danger: '#C62828',
  },
} as const;

export type MtInk = (typeof MT_PALETTE)[keyof typeof MT_PALETTE];

/** "https://www.exness.com/en" → "exness.com": the broker's identity, as a link reads. */
export const domainOf = (website: string | null | undefined): string | null => {
  if (!website) return null;
  try {
    const url = new URL(/^https?:/i.test(website) ? website : `https://${website}`);
    return url.host.replace(/^www\./i, '') || null;
  } catch {
    return null;
  }
};
