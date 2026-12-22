import AsyncStorage from '@react-native-async-storage/async-storage';

import { logger } from '@/utils/logger';

import { knownUsdInr, onUsdInrRemembered, rememberUsdInr } from './fxMemory';

/**
 * Keeps the last real USD→INR rate on the device between launches, so a cold
 * start that cannot reach the server converts at the last rate the server
 * actually gave — not at a number written into the app.
 *
 * A market rate, not anyone's data: it survives sign-out, and plain
 * AsyncStorage is the right place for it. Started once by RootNavigator.
 */
const KEY = 'terminal.fx.usdinr.v1';

let started = false;

export const startFxPersistence = async (): Promise<void> => {
  if (started) return;
  started = true;
  try {
    const raw = await AsyncStorage.getItem(KEY);
    // A rate fetched while this was reading is newer — keep it.
    if (raw && knownUsdInr() === null) rememberUsdInr(Number(raw));
  } catch (error) {
    logger.info('[fx] no saved rate', error);
  }
  onUsdInrRemembered((rate) => {
    AsyncStorage.setItem(KEY, String(rate)).catch((error: unknown) => logger.info('[fx] could not save rate', error));
  });
};
