import * as SecureStore from 'expo-secure-store';

import { logger } from '@/utils/logger';
import type { AuthTokens } from '@/types/auth';

/**
 * Token vault, backed by the iOS Keychain and the Android Keystore (§21).
 *
 * Auth tokens NEVER touch AsyncStorage — that is a plaintext SQLite file
 * readable by anything with filesystem access on a rooted device. Only
 * non-sensitive preferences go there (see `prefs.ts`).
 */
const ACCESS_TOKEN_KEY = 'terminal.auth.accessToken';
const REFRESH_TOKEN_KEY = 'terminal.auth.refreshToken';

const options: SecureStore.SecureStoreOptions = {
  // The trader must be able to receive fill notifications and have the app
  // resume its session on launch, so the item has to survive first unlock
  // — but it is never synced to another device or to a backup.
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

const setItem = async (key: string, value: string): Promise<void> => {
  await SecureStore.setItemAsync(key, value, options);
};

const getItem = async (key: string): Promise<string | null> => {
  try {
    return await SecureStore.getItemAsync(key, options);
  } catch (error) {
    // A corrupted or un-decryptable entry must not wedge the app at launch;
    // treat it as "no session" and let the trader sign in again.
    logger.warn('[secureStorage] read failed, treating as empty', error);
    return null;
  }
};

const removeItem = async (key: string): Promise<void> => {
  try {
    await SecureStore.deleteItemAsync(key, options);
  } catch (error) {
    logger.warn('[secureStorage] delete failed', error);
  }
};

export const secureStorage = {
  async saveTokens(tokens: AuthTokens): Promise<void> {
    await Promise.all([
      setItem(ACCESS_TOKEN_KEY, tokens.accessToken),
      setItem(REFRESH_TOKEN_KEY, tokens.refreshToken),
    ]);
  },

  async saveAccessToken(accessToken: string): Promise<void> {
    await setItem(ACCESS_TOKEN_KEY, accessToken);
  },

  async getTokens(): Promise<AuthTokens | null> {
    const [accessToken, refreshToken] = await Promise.all([
      getItem(ACCESS_TOKEN_KEY),
      getItem(REFRESH_TOKEN_KEY),
    ]);
    if (!accessToken || !refreshToken) return null;
    return { accessToken, refreshToken };
  },

  async getAccessToken(): Promise<string | null> {
    return getItem(ACCESS_TOKEN_KEY);
  },

  async clear(): Promise<void> {
    await Promise.all([removeItem(ACCESS_TOKEN_KEY), removeItem(REFRESH_TOKEN_KEY)]);
  },

  isAvailable: SecureStore.isAvailableAsync,
};
