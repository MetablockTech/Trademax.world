import Constants from 'expo-constants';

/**
 * What this build was branded as at build time: app.json for the platform's
 * own app, or brands/<slug>/brand.json for a white-label broker's
 * (app.config.js, docs/WHITE-LABEL.md).
 *
 * Only the build-time identity lives here. The broker's name and logo as its
 * admin set them come from the server (store/siteContentStore). Everything
 * else is that broker's because the app talks to the broker's domain
 * (constants/env).
 */

/** The platform app's own scheme, used when the config names none (jest, a bare runtime). */
export const DEFAULT_APP_SCHEME = 'forexmt5';

/** The first of `expo.scheme` (a string or a list), lower-cased, or the default. */
export const readAppScheme = (expoConfig: { scheme?: string | string[] } | null | undefined): string => {
  const raw = expoConfig?.scheme;
  const first = Array.isArray(raw) ? raw[0] : raw;
  return typeof first === 'string' && first.trim() ? first.trim().toLowerCase() : DEFAULT_APP_SCHEME;
};

/**
 * This build's deep-link scheme. Every broker's app registers its own, so two
 * broker apps on one phone never answer each other's links.
 */
export const APP_SCHEME = readAppScheme(Constants.expoConfig);

/** Links into the app: `${APP_LINK_PREFIX}<path>`, e.g. `<scheme>://register?ref=CODE`. */
export const APP_LINK_PREFIX = `${APP_SCHEME}://`;
