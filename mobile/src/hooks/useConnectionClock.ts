import { useEffect, useState } from 'react';

import { ENV } from '@/constants/env';
import { useConnectionStore } from '@/store/connectionStore';
import { wsManager } from '@/websocket/WebSocketManager';

/**
 * Keeps the "Last updated 15:42:12" stamp moving without letting a
 * once-per-tick store write anywhere near the render path.
 *
 * The socket records its last data timestamp internally; this polls that
 * value on a slow timer. One interval for the whole app, instead of a
 * store update per inbound frame.
 */
export const useConnectionClock = (intervalMs = 1000): number => {
  const [lastDataAt, setLastDataAt] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => {
      const ts = wsManager.getLastDataAt();
      setLastDataAt((previous) => (ts !== previous ? ts : previous));
    }, intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);

  return lastDataAt;
};

/**
 * A ticking "now", for age labels that must count up while nothing else
 * on screen is changing.
 */
export const useNow = (intervalMs = 1000): number => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
};

/**
 * True when the displayed prices are no longer fresh enough to present as
 * live, whatever the socket believes about its own health (spec 14).
 */
export const useIsMarketDataStale = (): boolean => {
  const state = useConnectionStore((s) => s.state);
  const lastDataAt = useConnectionClock(2000);
  const now = useNow(2000);

  if (state !== 'connected') return true;
  if (lastDataAt === 0) return false;
  return now - lastDataAt > ENV.quoteStaleAfterMs;
};
