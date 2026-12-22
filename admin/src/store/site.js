import { create } from 'zustand';
import { api } from '../services/api';
import { applyBrandColors } from '../utils/brandTheme';

/**
 * Who this console belongs to — GET /api/tenant/config, by the domain it was
 * opened on: the platform (its own name and artwork), or a white-label
 * broker, whose owner and staff sign in at the broker's domain/admin and
 * should see the broker's name and logo, not the platform's.
 *
 * `loaded` stays false until the answer arrives, so the logo holds an empty
 * box rather than flashing the platform's.
 *
 * Its brand colours (branding.primaryColor / secondaryColor) re-tint the
 * console as soon as they arrive — before any login, so the sign-in page is
 * the broker's too (utils/brandTheme.js).
 */
/** Is this console open on a white-label broker's domain (not the platform's)? */
export const onBrokerSite = () => {
  const c = useSiteStore.getState().config;
  return !!c && c.isDefault === false;
};

/**
 * index.html carries the platform's icon (TradeMaxPro). A white-label
 * broker's console shows the broker's own logo there instead, or no icon.
 */
function applyFavicon(config) {
  if (typeof document === 'undefined' || !config || config.isDefault !== false) return;
  const href = config.branding?.logoUrl || 'data:,';
  for (const rel of ['icon', 'apple-touch-icon']) {
    const link = document.querySelector(`link[rel="${rel}"]`);
    if (link) { link.removeAttribute('type'); link.href = href; }
  }
}

export const useSiteStore = create((set, get) => ({
  config: null,
  loaded: false,

  async load() {
    if (get().loaded) return get().config;
    try {
      // The endpoint is HTTP-cacheable for a minute (it is public); the console
      // asks past that cache so colours just saved are not undone by a reload.
      const { data } = await api.get('/tenant/config', { params: { _: Date.now() } });
      const config = data?.data || null;
      if (config?.name && typeof document !== 'undefined') document.title = `${config.name} Admin`;
      applyFavicon(config);
      applyBrandColors(config?.branding);
      set({ config, loaded: true });
      return config;
    } catch (_) {
      // Offline / server down: keep the colours restored from the last visit.
      set({ config: null, loaded: true });
      return null;
    }
  },

  /** Footer Settings saved new colours: re-tint now, no reload. */
  applyBranding(colors) {
    const config = get().config;
    if (config) set({ config: { ...config, branding: { ...(config.branding || {}), ...colors } } });
    applyBrandColors(colors);
  },
}));
