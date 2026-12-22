import { useEffect, useRef } from 'react';
import { useSharedValue, withSequence, withTiming, type SharedValue } from 'react-native-reanimated';

import type { TickDirection } from '@/types/market';

const FLASH_IN_MS = 90;
const FLASH_OUT_MS = 260;

/**
 * Drives the green/red flash on a changing price.
 *
 * The animation runs on the UI thread via Reanimated shared values, so a
 * burst of ticks never queues work on the JS thread. That distinction is
 * the difference between a watchlist that stays at 60fps during a news
 * spike and one that stutters exactly when the trader is watching.
 *
 * `progress` is 0 at rest and animates to 1 then back; `direction` says
 * which colour to interpolate toward.
 */
export interface PriceFlash {
  progress: SharedValue<number>;
  direction: SharedValue<number>;
}

export const usePriceFlash = (
  price: string | null,
  tickDirection: TickDirection,
  enabled = true,
): PriceFlash => {
  const progress = useSharedValue(0);
  // 1 = up, -1 = down, 0 = neutral.
  const direction = useSharedValue(0);
  const previousPrice = useRef<string | null>(price);

  useEffect(() => {
    if (!enabled) return;
    if (price === null || price === previousPrice.current) return;

    previousPrice.current = price;
    if (tickDirection === 'flat') return;

    direction.value = tickDirection === 'up' ? 1 : -1;
    // Snap in, ease out — a fast attack reads as a discrete event, while a
    // slow release keeps the row legible instead of strobing.
    progress.value = withSequence(
      withTiming(1, { duration: FLASH_IN_MS }),
      withTiming(0, { duration: FLASH_OUT_MS }),
    );
  }, [price, tickDirection, enabled, progress, direction]);

  return { progress, direction };
};
