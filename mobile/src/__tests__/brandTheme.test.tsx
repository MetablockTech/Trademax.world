import fs from 'fs';
import path from 'path';
import React, { act } from 'react';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('@/api/client', () => ({ get: jest.fn(), post: jest.fn(), put: jest.fn(), patch: jest.fn(), del: jest.fn() }));
// At runtime Expo hands the app its app.json as expoConfig; jest-expo does not.
jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: require('../../app.json').expo } }));

/* eslint-disable import/first */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { adaptBrandColors } from '@/api/cms.api';
import { get } from '@/api/client';
import { Button } from '@/components/common/Button';
import {
  ACCENT_MIN_CONTRAST,
  NO_BRAND_COLORS,
  brandHex,
  buildTheme,
  contrastRatio,
  palettes,
  type Theme,
  type ThemeColors,
  type ThemeMode,
} from '@/constants/theme';
import { ThemeProvider, useTheme } from '@/hooks/useTheme';
import { useSettingsStore } from '@/store/settingsStore';
import { SERVICE_TIMES_DEFAULTS, appName, sanitiseBrandColors, useSiteContentStore } from '@/store/siteContentStore';
/* eslint-enable import/first */

/**
 * Brand colours — Admin → CMS Pages → Footer Settings → Brand colours, served
 * on /api/cms/footer-links, kept by siteContentStore and applied by the
 * ThemeProvider. Only the accent family is the broker's; market colours are
 * never touched.
 */

const MODES: ThemeMode[] = ['light', 'dark'];
const BRAND_KEYS: (keyof ThemeColors)[] = ['accent', 'accentSoft', 'onAccent'];
const HEX = /^#[0-9A-F]{6}$/;
const mockGet = get as jest.Mock;

/** 216 colours across the whole cube — every brand colour someone could pick, near enough. */
const SWEEP = ((): string[] => {
  const steps = [0, 51, 102, 153, 204, 255];
  const out: string[] = [];
  for (const r of steps) for (const g of steps) for (const b of steps) {
    out.push(`#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`.toUpperCase());
  }
  return out;
})();

describe('the brand palette', () => {
  it("with no brand colour (or a broken one) the palettes are exactly the platform's", () => {
    for (const mode of MODES) {
      expect(buildTheme(mode).colors).toEqual(palettes[mode]);
      for (const brand of [NO_BRAND_COLORS, { primary: 'blue', secondary: null }, { primary: null, secondary: '#FF0000' }]) {
        expect(buildTheme(mode, brand).colors).toEqual(palettes[mode]);
      }
    }
    // The defaults themselves, so "unchanged" means something.
    expect([palettes.light.accent, palettes.dark.accent]).toEqual(['#1E63E9', '#4C8DFF']);
    // The primary button's label was `inverse` (= surface) on the accent; it still is.
    expect([palettes.light.onAccent, palettes.dark.onAccent]).toEqual([palettes.light.surface, palettes.dark.surface]);
  });

  it('a brand colour that reads is used as it is, in both modes', () => {
    expect(buildTheme('light', { primary: '#7c3aed', secondary: null }).colors.accent).toBe('#7C3AED');
    expect(buildTheme('dark', { primary: '#0EA5E9', secondary: null }).colors.accent).toBe('#0EA5E9');
  });

  it('one that would not read as text becomes the nearest shade of it that does', () => {
    const yellowOnWhite = buildTheme('light', { primary: '#FCD535', secondary: null }).colors;
    const navyOnBlack = buildTheme('dark', { primary: '#0A1F44', secondary: null }).colors;
    expect(yellowOnWhite.accent).not.toBe('#FCD535');
    expect(navyOnBlack.accent).not.toBe('#0A1F44');
    for (const c of [yellowOnWhite, navyOnBlack]) {
      for (const s of [c.bg, c.surface, c.surfaceAlt]) expect(contrastRatio(c.accent, s)).toBeGreaterThanOrEqual(ACCENT_MIN_CONTRAST);
    }
  });

  it('for any colour: the accent reads on the page, text on the accent reads, and both stay #RRGGBB', () => {
    for (const mode of MODES) {
      for (const primary of SWEEP) {
        const c = buildTheme(mode, { primary, secondary: null }).colors;
        expect(c.accent).toMatch(HEX); // the chart appends an alpha to it
        expect(c.accentSoft).toMatch(HEX);
        expect(contrastRatio(c.onAccent, c.accent)).toBeGreaterThanOrEqual(4.5);
        for (const s of [c.bg, c.surface, c.surfaceAlt]) expect(contrastRatio(c.accent, s)).toBeGreaterThanOrEqual(ACCENT_MIN_CONTRAST);
      }
    }
  });

  it('market colours never change: up / down, the MT blue for buy and profit, warnings, surfaces', () => {
    for (const mode of MODES) {
      for (const primary of ['#E53935', '#00C853', '#FCD535', '#0A1F44', '#1E63E9']) {
        const c = buildTheme(mode, { primary, secondary: '#FF00FF' }).colors;
        for (const k of Object.keys(palettes[mode]) as (keyof ThemeColors)[]) {
          if (!BRAND_KEYS.includes(k)) expect([k, c[k]]).toEqual([k, palettes[mode][k]]);
        }
      }
    }
    // `positive` is what the buy / profit rows showed before: the old accent.
    expect([palettes.light.positive, palettes.dark.positive]).toEqual(['#1E63E9', '#4C8DFF']);
  });

  it('no row paints a buy, a profit or a fill with the (brand) accent', () => {
    const files: string[] = [];
    const walk = (d: string): void => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, e.name);
        if (e.isDirectory()) { if (e.name !== '__tests__') walk(full); } else if (/\.tsx?$/.test(e.name)) files.push(full);
      }
    };
    walk(path.join(__dirname, '..'));
    const PAIRED = [/\?\s*colors\.accent\s*:\s*colors\.down/, /[<>]=?\s*0\s*\?\s*colors\.accent\b/, /'FILLED'\s*\?\s*colors\.accent\b/];
    const offenders = files.filter((f) => {
      const src = fs.readFileSync(f, 'utf8').replace(/\s+/g, ' ');
      return PAIRED.some((re) => re.test(src));
    });
    expect(offenders).toEqual([]);
  });

  it('brandHex takes #RRGGBB only', () => {
    expect(brandHex(' #0ea5e9 ')).toBe('#0EA5E9');
    for (const bad of ['red', '#FFF', '#12345G', '0EA5E9', '#0EA5E9;', null, undefined, 123, {}]) expect(brandHex(bad)).toBeNull();
  });
});

/* ── The provider and a real button ────────────────────────────────── */

interface Node { type: unknown; props: Record<string, unknown>; findAll(p: (n: Node) => boolean): Node[] }
interface Renderer { root: Node; unmount(): void }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { create } = require('react-test-renderer') as { create: (el: React.ReactElement) => Renderer };

const seen: { theme: Theme | null } = { theme: null };
const Probe = (): null => {
  seen.theme = useTheme();
  return null;
};
const flat = (style: unknown): Record<string, unknown> =>
  (Array.isArray(style) ? style.flat(Infinity).reduce((a: Record<string, unknown>, s) => ({ ...a, ...flat(s) }), {}) : (style as Record<string, unknown>) ?? {});

describe('the theme provider', () => {
  let r: Renderer | null = null;
  beforeEach(() => {
    useSettingsStore.setState({ themeMode: 'light' });
    useSiteContentStore.setState({ brandColors: NO_BRAND_COLORS });
  });
  afterEach(() => {
    if (r) act(() => r!.unmount());
    r = null;
    useSiteContentStore.setState({ brandColors: NO_BRAND_COLORS });
  });

  it("re-tints from the store's colours, both ways, without a remount", async () => {
    await act(async () => { r = create(<ThemeProvider><Probe /></ThemeProvider>); });
    expect(seen.theme!.colors.accent).toBe('#1E63E9');
    await act(async () => { useSiteContentStore.setState({ brandColors: { primary: '#7C3AED', secondary: null } }); });
    expect(seen.theme!.colors.accent).toBe('#7C3AED');
    expect(seen.theme!.colors.up).toBe(palettes.light.up);
    await act(async () => { useSettingsStore.setState({ themeMode: 'dark' }); });
    expect(seen.theme!.mode).toBe('dark');
    expect(contrastRatio(seen.theme!.colors.accent, palettes.dark.bg)).toBeGreaterThanOrEqual(ACCENT_MIN_CONTRAST);
    await act(async () => { useSiteContentStore.setState({ brandColors: NO_BRAND_COLORS }); });
    expect(seen.theme!.colors).toEqual(palettes.dark);
  });

  it("the primary button's label is dark on a light brand colour and white on a dark one", async () => {
    const labelColour = async (primary: string): Promise<unknown> => {
      useSiteContentStore.setState({ brandColors: { primary, secondary: null } });
      await act(async () => { r = create(<ThemeProvider><Button label="Deposit" onPress={jest.fn()} /></ThemeProvider>); });
      const text = r!.root.findAll((n) => n.type === 'Text' && n.props.children === 'Deposit')[0]!;
      const colour = flat(text.props.style).color;
      act(() => r!.unmount());
      r = null;
      return colour;
    };
    useSettingsStore.setState({ themeMode: 'dark' });
    expect(await labelColour('#FCD535')).toBe('#000000');
    useSettingsStore.setState({ themeMode: 'light' });
    expect(await labelColour('#0A1F44')).toBe('#FFFFFF');
  });
});

/* ── Kept on the device like the name and logo ─────────────────────── */

describe('the brand colours in the site content store', () => {
  const FOOTER = '/api/cms/footer-links';
  beforeEach(async () => {
    mockGet.mockReset();
    await AsyncStorage.clear();
    useSiteContentStore.setState({ brand: { name: appName(), logoUrl: null }, brandColors: NO_BRAND_COLORS, serviceTimes: SERVICE_TIMES_DEFAULTS, hydrated: false });
  });

  it("the server's colours: only #RRGGBB is taken", () => {
    expect(adaptBrandColors({ links: [], config: { brand: 'Acme', primaryColor: '#0ea5e9', secondaryColor: 'url(javascript:x)' } }))
      .toEqual({ primary: '#0EA5E9', secondary: null });
    expect(adaptBrandColors({ config: {} })).toEqual(NO_BRAND_COLORS);
    expect(adaptBrandColors(null)).toEqual(NO_BRAND_COLORS);
  });

  it('are refreshed from the footer config, kept for the next launch, and the next launch starts with them', async () => {
    mockGet.mockImplementation((url: string) => Promise.resolve(url === FOOTER
      ? { links: [], config: { brand: 'Acme', primaryColor: '#0ea5e9', secondaryColor: '#F97316' } }
      : {}));
    await useSiteContentStore.getState().refresh();
    expect(useSiteContentStore.getState().brandColors).toEqual({ primary: '#0EA5E9', secondary: '#F97316' });

    useSiteContentStore.setState({ brandColors: NO_BRAND_COLORS, hydrated: false });
    await useSiteContentStore.getState().hydrate();
    expect(useSiteContentStore.getState().brandColors).toEqual({ primary: '#0EA5E9', secondary: '#F97316' });
    expect(useSiteContentStore.getState().brand.name).toBe('Acme');
  });

  it('cleared by the admin = cleared in the app; a failed read keeps what the app has', async () => {
    useSiteContentStore.setState({ brandColors: { primary: '#0EA5E9', secondary: null } });
    mockGet.mockImplementation((url: string) => Promise.resolve(url === FOOTER ? { links: [], config: { brand: 'Acme' } } : {}));
    await useSiteContentStore.getState().refresh();
    expect(useSiteContentStore.getState().brandColors).toEqual(NO_BRAND_COLORS);

    useSiteContentStore.setState({ brandColors: { primary: '#0EA5E9', secondary: null } });
    mockGet.mockImplementation((url: string) => (url === FOOTER ? Promise.reject(new Error('down')) : Promise.resolve({})));
    await useSiteContentStore.getState().refresh();
    expect(useSiteContentStore.getState().brandColors.primary).toBe('#0EA5E9');
  });

  it('a damaged cache never puts a non-colour into the theme', async () => {
    for (const brandColors of [{ primary: 'red', secondary: '#12345G' }, 'garbage', { primary: 42, secondary: ['#FFFFFF'] }]) {
      useSiteContentStore.setState({ brandColors: NO_BRAND_COLORS, hydrated: false });
      await AsyncStorage.setItem('terminal.site.v1', JSON.stringify({ brand: { name: 'Acme' }, brandColors }));
      await useSiteContentStore.getState().hydrate();
      expect(useSiteContentStore.getState().brandColors).toEqual(NO_BRAND_COLORS);
    }
    // A cache from before colours existed leaves them as they are.
    useSiteContentStore.setState({ brandColors: { primary: '#123456', secondary: null }, hydrated: false });
    await AsyncStorage.setItem('terminal.site.v1', JSON.stringify({ brand: { name: 'Acme' } }));
    await useSiteContentStore.getState().hydrate();
    expect(useSiteContentStore.getState().brandColors.primary).toBe('#123456');
    expect(sanitiseBrandColors({ primary: '#abcdef', secondary: ' #ABCDEF ' })).toEqual({ primary: '#ABCDEF', secondary: '#ABCDEF' });
  });
});
