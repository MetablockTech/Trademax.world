import { logger } from '@/utils/logger';
import { uniqueId } from '@/utils/scheduling';

/**
 * A stable id for this install, sent with every request as X-Device-Id.
 *
 * The server records it on each order so the broker can see several accounts
 * trading from one phone (Admin → Trading Rules → Same IP / device — the
 * terms' "same IP / same device" rule). It identifies the install, nothing
 * about the person, so AsyncStorage is the right place: losing it only means
 * a new id. Read once and cached; the first request after launch waits for it.
 *
 * AsyncStorage is required lazily: api/client imports this module, and
 * loading the native module at import time would break every place that
 * imports the client where no native module exists (tests, tooling). Without
 * storage the header is simply not sent.
 */
const KEY = 'terminal.deviceId';

let cached: string | null = null;
let loading: Promise<string | null> | null = null;

export const getDeviceId = (): Promise<string | null> => {
  if (cached) return Promise.resolve(cached);
  if (!loading) {
    loading = (async () => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const AsyncStorage = require('@react-native-async-storage/async-storage').default as {
          getItem: (k: string) => Promise<string | null>;
          setItem: (k: string, v: string) => Promise<void>;
        };
        let id = await AsyncStorage.getItem(KEY);
        if (!id) {
          id = uniqueId('dev');
          await AsyncStorage.setItem(KEY, id);
        }
        cached = id;
        return id;
      } catch (error) {
        logger.info('[deviceId] unavailable', error);
        return null;
      } finally {
        loading = null;
      }
    })();
  }
  return loading;
};
