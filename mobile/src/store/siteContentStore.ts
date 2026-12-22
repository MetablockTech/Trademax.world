import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import { create } from 'zustand';

import { cmsApi } from '@/api/cms.api';
import { NO_BRAND_COLORS, brandHex, type BrandColors } from '@/constants/theme';
import { logger } from '@/utils/logger';

/**
 * What the admin says about the platform rather than about one trader: its
 * brand (Admin → CMS Pages → Footer Settings — name, logo and brand colours)
 * and the turnaround times the pages promise (Admin → Service Times).
 *
 * The colours re-tint the app's accent (hooks/useTheme → constants/theme
 * brandPalette); null is the app's own palette.
 *
 * Kept on the device between launches so the drawer and the sign-in screen
 * show the admin's brand from the first frame, not after a round-trip. It is
 * public content, so it survives sign-out (it is not in resetSessionStores)
 * and plain AsyncStorage is the right place for it.
 *
 * Before anything has ever been fetched: the app's own name from app.json and
 * the times the pages printed before they were the admin's — the server's
 * defaults, held equal by a test.
 */

export interface ServiceTimes {
  supportReply: string;
  depositReview: string;
  withdrawalProcessing: string;
}

export const SERVICE_TIMES_DEFAULTS: ServiceTimes = {
  supportReply: '2–4 hours',
  depositReview: '1–24 hours',
  withdrawalProcessing: '1–24 hours',
};

export interface Brand {
  name: string;
  /** The admin's logo (resolved to a full URL), or null for the bundled one. */
  logoUrl: string | null;
}

/** The app's own name — app.json `expo.name`, read at runtime rather than written here. */
export const appName = (): string => Constants.expoConfig?.name?.trim() || '';

export type { BrandColors } from '@/constants/theme';

interface SiteContentState {
  brand: Brand;
  /** Footer Settings → Brand colours, '#RRGGBB' or null each. */
  brandColors: BrandColors;
  serviceTimes: ServiceTimes;
  hydrated: boolean;
  hydrate: () => Promise<void>;
  refresh: () => Promise<void>;
}

const KEY = 'terminal.site.v1';

/** Only '#RRGGBB' survives; anything else is null — the app's own palette. */
export const sanitiseBrandColors = (raw: unknown): BrandColors => {
  const c = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return { primary: brandHex(c.primary), secondary: brandHex(c.secondary) };
};

/**
 * Keeps only strings it recognises, so a damaged cache never blanks a label
 * — nor puts a colour that is not a colour into the theme.
 */
const sanitise = (
  raw: unknown,
): { brand?: Brand; brandColors?: BrandColors; serviceTimes?: Partial<ServiceTimes> } => {
  if (!raw || typeof raw !== 'object') return {};
  const r = raw as Record<string, unknown>;
  const b = (r.brand && typeof r.brand === 'object' ? r.brand : {}) as Record<string, unknown>;
  const t = (r.serviceTimes && typeof r.serviceTimes === 'object' ? r.serviceTimes : {}) as Record<string, unknown>;
  const times: Partial<ServiceTimes> = {};
  for (const k of Object.keys(SERVICE_TIMES_DEFAULTS) as (keyof ServiceTimes)[]) {
    if (typeof t[k] === 'string' && (t[k] as string).trim()) times[k] = (t[k] as string).trim();
  }
  return {
    brand: typeof b.name === 'string' && b.name.trim()
      ? { name: b.name.trim(), logoUrl: typeof b.logoUrl === 'string' && b.logoUrl ? b.logoUrl : null }
      : undefined,
    brandColors: r.brandColors !== undefined ? sanitiseBrandColors(r.brandColors) : undefined,
    serviceTimes: times,
  };
};

export const useSiteContentStore = create<SiteContentState>((set, get) => ({
  brand: { name: appName(), logoUrl: null },
  brandColors: NO_BRAND_COLORS,
  serviceTimes: SERVICE_TIMES_DEFAULTS,
  hydrated: false,

  async hydrate() {
    try {
      const raw = await AsyncStorage.getItem(KEY);
      const saved = sanitise(raw ? JSON.parse(raw) : null);
      set((s) => ({
        brand: saved.brand ?? s.brand,
        brandColors: saved.brandColors ?? s.brandColors,
        serviceTimes: { ...s.serviceTimes, ...saved.serviceTimes },
        hydrated: true,
      }));
    } catch (error) {
      logger.info('[site] no saved content', error);
      set({ hydrated: true });
    }
  },

  /**
   * Each half independently: a brand outage must not freeze the times, nor the
   * reverse. A brand answer with no name keeps the name the app has, but its
   * colours are taken as they are — none means the admin cleared them.
   */
  async refresh() {
    const [site, times] = await Promise.allSettled([cmsApi.siteBrand(), cmsApi.serviceTimes()]);
    const next = {
      brand: site.status === 'fulfilled' && site.value.brand ? site.value.brand : get().brand,
      brandColors: site.status === 'fulfilled' ? sanitiseBrandColors(site.value.colors) : get().brandColors,
      serviceTimes: times.status === 'fulfilled' ? { ...SERVICE_TIMES_DEFAULTS, ...times.value } : get().serviceTimes,
    };
    set(next);
    try {
      await AsyncStorage.setItem(KEY, JSON.stringify(next));
    } catch (error) {
      logger.info('[site] could not save content', error);
    }
  },
}));

export const selectBrand = (s: SiteContentState): Brand => s.brand;
export const selectBrandColors = (s: SiteContentState): BrandColors => s.brandColors;
export const selectServiceTimes = (s: SiteContentState): ServiceTimes => s.serviceTimes;
