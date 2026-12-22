/**
 * Brand colours for the console — Admin → CMS Pages → Footer Settings.
 *
 * The site's two colours (GET /api/tenant/config → branding.primaryColor /
 * secondaryColor, '#RRGGBB' or '' for the default palette) become CSS
 * variables on <html>. tailwind.config.js reads the whole `primary-*` palette
 * and the `accent` colours from those variables, and index.css holds the
 * platform's own values as the defaults, so with nothing set the console is
 * exactly as it was.
 *
 * From one hex this derives:
 *   --color-primary-50…900   the Tailwind scale (500 is the colour itself)
 *   --color-primary-hi       the button gradient's highlight
 *   --color-on-primary       text on a primary fill — dark ink or white, by contrast
 *   --color-primary-text-light / -dark
 *                            the colour as TEXT: the nearest shade of it that
 *                            reads (≥ 4.5:1) on the light / dark surfaces
 *   --color-accent…          the same for the accent (secondaryColor; blank =
 *                            the primary, as in the default look where both are
 *                            the same yellow)
 *
 * <html data-brand-primary / data-brand-accent> marks a custom colour so the
 * readability rules in index.css only apply then.
 *
 * The last colours applied are kept in localStorage so the next load — the
 * login page included — is branded from the first paint (restoreBrandColors).
 */

const HEX = /^#[0-9a-f]{6}$/i;
const STORAGE_KEY = 'admin_brand_colors';

export const DEFAULT_PRIMARY = '#FCD535';

/** '#0ea5e9' → '#0EA5E9'; anything that is not #RRGGBB → ''. */
export const normaliseHex = (v) => {
  const s = String(v ?? '').trim();
  return HEX.test(s) ? s.toUpperCase() : '';
};
export const isHexColor = (v) => HEX.test(String(v ?? '').trim());

const WHITE = [255, 255, 255];
const BLACK = [0, 0, 0];
const INK = [17, 24, 39]; // #111827 — the console's dark text on a primary fill

// The surfaces text sits on (index.css): page, card, panel — per theme.
const LIGHT_SURFACES = [[244, 246, 249], [255, 255, 255], [248, 250, 252]];
const DARK_SURFACES = [[15, 15, 18], [26, 26, 31], [31, 31, 37]];

const rgbOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const hexOf = (rgb) => `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
const mix = (rgb, to, t) => rgb.map((c, i) => Math.round(c + (to[i] - c) * t));
const triplet = (rgb) => rgb.join(' ');

const channel = (c) => {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const luminance = ([r, g, b]) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);

/** WCAG contrast ratio of two [r, g, b] colours (1–21). */
export const contrastRatio = (a, b) => {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};

/** The nearest shade of `rgb`, stepping towards `to`, that reads ≥ min:1 on every surface. */
const readableOn = (rgb, surfaces, to, min = 4.5) => {
  for (let step = 0; step <= 25; step++) {
    const c = mix(rgb, to, step / 25);
    if (surfaces.every((s) => contrastRatio(c, s) >= min)) return c;
  }
  return to;
};

/** Dark ink or white — whichever reads better on a fill of `rgb`. */
const inkOn = (rgb) => (contrastRatio(INK, rgb) >= contrastRatio(WHITE, rgb) ? INK : WHITE);

// Tailwind-like scale around the colour: tints towards white, shades towards black.
const SCALE = [
  [50, WHITE, 0.92], [100, WHITE, 0.82], [200, WHITE, 0.64], [300, WHITE, 0.45], [400, WHITE, 0.22],
  [500, null, 0],
  [600, BLACK, 0.12], [700, BLACK, 0.3], [800, BLACK, 0.48], [900, BLACK, 0.64],
];

const PRIMARY_VARS = [
  ...SCALE.map(([n]) => `--color-primary-${n}`),
  '--color-primary-hi', '--color-on-primary', '--color-primary-text-light', '--color-primary-text-dark',
];
const ACCENT_VARS = ['--color-accent', '--color-accent-dark', '--color-on-accent', '--color-accent-text-light', '--color-accent-text-dark'];

/**
 * The CSS variables for a site's colours, as 'r g b' triplets — only for the
 * colours that are set; the rest keep index.css's defaults. Also: everything
 * the Footer Settings preview shows, as hex.
 */
export function brandVars(branding) {
  const primary = normaliseHex(branding?.primaryColor);
  const accent = normaliseHex(branding?.secondaryColor) || primary;
  const vars = {};
  if (primary) {
    const p = rgbOf(primary);
    for (const [n, to, t] of SCALE) vars[`--color-primary-${n}`] = triplet(to ? mix(p, to, t) : p);
    vars['--color-primary-hi'] = triplet(mix(p, WHITE, 0.15));
    vars['--color-on-primary'] = triplet(inkOn(p));
    vars['--color-primary-text-light'] = triplet(readableOn(p, LIGHT_SURFACES, BLACK));
    vars['--color-primary-text-dark'] = triplet(readableOn(p, DARK_SURFACES, WHITE));
  }
  if (accent) {
    const a = rgbOf(accent);
    vars['--color-accent'] = triplet(a);
    vars['--color-accent-dark'] = triplet(mix(a, BLACK, 0.45));
    vars['--color-on-accent'] = triplet(inkOn(a));
    vars['--color-accent-text-light'] = triplet(readableOn(a, LIGHT_SURFACES, BLACK));
    vars['--color-accent-text-dark'] = triplet(readableOn(a, DARK_SURFACES, WHITE));
  }
  return { vars, primary, accent };
}

/**
 * What the preview card shows for one theme: the button fill and its text,
 * and the accent as text — the same derivation the console applies.
 */
export function previewColors(branding, theme) {
  const primary = normaliseHex(branding?.primaryColor) || DEFAULT_PRIMARY;
  const accent = normaliseHex(branding?.secondaryColor) || primary;
  const surfaces = theme === 'light' ? LIGHT_SURFACES : DARK_SURFACES;
  const towards = theme === 'light' ? BLACK : WHITE;
  const p = rgbOf(primary);
  const a = rgbOf(accent);
  const defaultLook = !normaliseHex(branding?.primaryColor) && !normaliseHex(branding?.secondaryColor);
  return {
    surface: hexOf(surfaces[1]),
    button: primary,
    buttonText: hexOf(inkOn(p)),
    // The default look keeps its own light-mode gold (index.css), as the console does.
    accentText: defaultLook ? (theme === 'light' ? '#A16207' : DEFAULT_PRIMARY) : hexOf(readableOn(a, surfaces, towards)),
  };
}

/** Re-tint the console with a site's colours ('' / missing = the default palette). */
export function applyBrandColors(branding, { persist = true } = {}) {
  if (typeof document === 'undefined') return;
  const { vars, primary, accent } = brandVars(branding);
  const root = document.documentElement;
  for (const name of [...PRIMARY_VARS, ...ACCENT_VARS]) {
    if (vars[name]) root.style.setProperty(name, vars[name]);
    else root.style.removeProperty(name);
  }
  root.toggleAttribute('data-brand-primary', !!primary);
  root.toggleAttribute('data-brand-accent', !!accent);
  if (!persist) return;
  try {
    const secondary = normaliseHex(branding?.secondaryColor);
    if (primary || secondary) localStorage.setItem(STORAGE_KEY, JSON.stringify({ primaryColor: primary, secondaryColor: secondary }));
    else localStorage.removeItem(STORAGE_KEY);
  } catch (_) { /* private mode — the next load is branded after the fetch instead */ }
}

/** Before the first paint: the colours this console last applied (main.jsx). */
export function restoreBrandColors() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (saved) applyBrandColors(saved, { persist: false });
  } catch (_) { /* a damaged entry — the fetch replaces it */ }
}
