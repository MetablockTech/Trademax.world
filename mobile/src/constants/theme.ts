/**
 * Design tokens for the terminal.
 *
 * Light is the primary theme (§17). The palette is deliberately narrow:
 * near-white surfaces, hairline grey borders, one accent, and green/red
 * reserved EXCLUSIVELY for market direction so a red number always means
 * "price down" and never "button" or "error chrome".
 */
export type ThemeMode = 'light' | 'dark';

export interface ThemeColors {
  bg: string;
  surface: string;
  surfaceAlt: string;
  surfaceSunken: string;
  border: string;
  borderStrong: string;
  text: string;
  textSecondary: string;
  textTertiary: string;
  /**
   * The brand colour: buttons, active chips and tabs, links, switches,
   * focused inputs, the line chart. A broker's own colour replaces it at
   * runtime (Admin → CMS Pages → Footer Settings) — see brandPalette.
   */
  accent: string;
  accentSoft: string;
  /** Text / icons drawn ON an accent fill — dark or white, whichever reads. */
  onAccent: string;
  /**
   * MetaTrader's blue for the good side of a pair whose other side is `down`:
   * a BUY, a profit, a fill (position / order rows, floating P&L, history).
   * It looks like the default accent but carries meaning, so it is never
   * brand-tinted — a red brand must not paint profits red.
   */
  positive: string;
  up: string;
  upSoft: string;
  down: string;
  downSoft: string;
  neutral: string;
  warning: string;
  warningSoft: string;
  danger: string;
  overlay: string;
  chartGrid: string;
  chartText: string;
  skeleton: string;
}

const light: ThemeColors = {
  bg: '#FFFFFF',
  surface: '#FFFFFF',
  surfaceAlt: '#F7F8FA',
  surfaceSunken: '#F0F2F5',
  border: '#E6E8EC',
  borderStrong: '#D2D6DC',
  text: '#0D1117',
  textSecondary: '#5B6470',
  textTertiary: '#8A929E',
  accent: '#1E63E9',
  accentSoft: '#E8F0FE',
  onAccent: '#FFFFFF',
  positive: '#1E63E9',
  up: '#0F9D58',
  upSoft: '#E6F4EC',
  down: '#E02F2F',
  downSoft: '#FDECEC',
  neutral: '#8A929E',
  warning: '#B26A00',
  warningSoft: '#FFF4E0',
  danger: '#C62828',
  overlay: 'rgba(13, 17, 23, 0.45)',
  chartGrid: '#EDEFF2',
  chartText: '#5B6470',
  skeleton: '#EDEFF2',
};

/**
 * True black, not a dark navy.
 *
 * The page itself is #000 and the raised surfaces are the near-blacks that sit
 * ON it. They are kept as distinct steps rather than all being #000 because
 * depth is the only thing separating a card from the page once colour is gone
 * — flatten them and a quote row, its card and the screen behind it become one
 * undifferentiated field.
 *
 * On OLED the #000 page costs no light at all, which is most of the screen on
 * a terminal, and it is why the borders below are lifted slightly: a hairline
 * tuned against #0B0E13 disappears entirely against #000.
 */
const dark: ThemeColors = {
  bg: '#000000',
  surface: '#0B0B0D',
  surfaceAlt: '#141417',
  surfaceSunken: '#050506',
  border: '#22222A',
  borderStrong: '#34343E',
  text: '#FFFFFF',
  textSecondary: '#A6A6B0',
  textTertiary: '#73737E',
  accent: '#4C8DFF',
  accentSoft: '#101B2E',
  // = surface: what the primary button's label has always been on this blue.
  onAccent: '#0B0B0D',
  positive: '#4C8DFF',
  up: '#26A96C',
  upSoft: '#0A1F16',
  down: '#F0524D',
  downSoft: '#220F0F',
  neutral: '#73737E',
  warning: '#E0A038',
  warningSoft: '#231A0B',
  danger: '#F0524D',
  // Heavier than the light theme's: a scrim over a black page has to be
  // clearly darker than the page or the modal looks unanchored.
  overlay: 'rgba(0, 0, 0, 0.72)',
  chartGrid: '#1A1A20',
  chartText: '#A6A6B0',
  skeleton: '#16161A',
};

export const palettes: Record<ThemeMode, ThemeColors> = { light, dark };

/**
 * Compact scale. A trading terminal shows more rows per screen than a
 * consumer app, so the base unit is 4 and card padding tops out at 12.
 */
export const spacing = {
  xxs: 2,
  xs: 4,
  sm: 6,
  md: 8,
  lg: 12,
  xl: 16,
  xxl: 24,
} as const;

export const radius = {
  sm: 4,
  md: 6,
  lg: 8,
  pill: 999,
} as const;

export const fontSize = {
  micro: 10,
  tiny: 11,
  small: 12,
  body: 13,
  medium: 14,
  large: 16,
  xl: 20,
  xxl: 26,
} as const;

/**
 * Prices, P&L and any column that must align vertically use tabular
 * figures — proportional digits make a scrolling quote list visibly
 * jitter as the last decimal changes.
 */
export const numericFont = {
  fontVariant: ['tabular-nums' as const],
};

export interface Theme {
  mode: ThemeMode;
  colors: ThemeColors;
  spacing: typeof spacing;
  radius: typeof radius;
  fontSize: typeof fontSize;
}

/* ── Brand colours ──────────────────────────────────────────────────────
 * A broker picks them in Admin → CMS Pages → Footer Settings; they reach
 * the app through GET /api/cms/footer-links (config.primaryColor /
 * secondaryColor) and siteContentStore, and the ThemeProvider rebuilds the
 * theme with them — no new build.
 *
 * Only the brand family changes: accent, accentSoft, onAccent. Market
 * direction (up / down, positive), warnings, errors and every surface stay
 * as they are. The app's design has one accent, so it takes primaryColor;
 * secondaryColor (the console's accent) is kept in the store but not drawn.
 */
export interface BrandColors {
  /** '#RRGGBB', or null for the platform palette. */
  primary: string | null;
  secondary: string | null;
}

export const NO_BRAND_COLORS: BrandColors = { primary: null, secondary: null };

/** '#0ea5e9' → '#0EA5E9'; anything that is not #RRGGBB → null. */
export const brandHex = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  return /^#[0-9A-Fa-f]{6}$/.test(v) ? v.toUpperCase() : null;
};

type Rgb = [number, number, number];

const rgbOf = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const hexOf = (rgb: Rgb): string =>
  `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
const mix = (rgb: Rgb, to: Rgb, t: number): Rgb =>
  rgb.map((c, i) => Math.round(c + (to[i]! - c) * t)) as Rgb;

const channel = (c: number): number => {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const luminance = ([r, g, b]: Rgb): number => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);

/** WCAG contrast ratio of two '#RRGGBB' colours, 1–21. */
export const contrastRatio = (a: string, b: string): number => {
  const la = luminance(rgbOf(a));
  const lb = luminance(rgbOf(b));
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};

/** Black or white, whichever reads better on `hex` (always ≥ 4.58:1). */
export const textOn = (hex: string): string =>
  (contrastRatio('#000000', hex) >= contrastRatio('#FFFFFF', hex) ? '#000000' : '#FFFFFF');

/** Text contrast the accent must keep on every surface it is drawn over (WCAG AA). */
export const ACCENT_MIN_CONTRAST = 4.5;

/**
 * The palette with a brand colour in place of the accent. The colour is used
 * as it is when it reads (≥ 4.5:1) on the mode's page and card surfaces —
 * it is also link and label text — else the nearest shade of it that does:
 * darker in light mode (a yellow brand), lighter in dark mode (a navy one).
 * Always '#RRGGBB': the chart appends an alpha to it.
 */
export const brandPalette = (
  base: ThemeColors,
  mode: ThemeMode,
  brand: BrandColors | null | undefined,
): ThemeColors => {
  const primary = brandHex(brand?.primary);
  if (!primary) return base;
  const surfaces = [base.bg, base.surface, base.surfaceAlt];
  const towards: Rgb = mode === 'dark' ? [255, 255, 255] : [0, 0, 0];
  let accent = hexOf(towards);
  for (let step = 0; step <= 25; step++) {
    const candidate = hexOf(mix(rgbOf(primary), towards, step / 25));
    if (surfaces.every((s) => contrastRatio(candidate, s) >= ACCENT_MIN_CONTRAST)) {
      accent = candidate;
      break;
    }
  }
  return {
    ...base,
    accent,
    // The defaults' proportions: ~10% accent over white, ~19% over black.
    accentSoft: hexOf(mix(rgbOf(base.bg), rgbOf(accent), mode === 'dark' ? 0.19 : 0.1)),
    onAccent: textOn(accent),
  };
};

export const buildTheme = (mode: ThemeMode, brand?: BrandColors | null): Theme => ({
  mode,
  colors: brandPalette(palettes[mode], mode, brand),
  spacing,
  radius,
  fontSize,
});
