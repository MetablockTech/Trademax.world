/**
 * Timing helpers used on the hot paths.
 *
 * `throttle` here is LEADING + TRAILING on purpose: a price tick should
 * paint immediately, and the last tick of a burst must never be dropped
 * or the displayed price ends up permanently one tick behind the market.
 */
export const throttle = <A extends unknown[]>(
  fn: (...args: A) => void,
  waitMs: number,
): ((...args: A) => void) & { cancel: () => void; flush: () => void } => {
  let lastCall = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: A | null = null;

  const invoke = (args: A): void => {
    lastCall = Date.now();
    pending = null;
    fn(...args);
  };

  const throttled = (...args: A): void => {
    const now = Date.now();
    const remaining = waitMs - (now - lastCall);
    if (remaining <= 0) {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      invoke(args);
      return;
    }
    pending = args;
    if (!timer) {
      timer = setTimeout(() => {
        timer = null;
        if (pending) invoke(pending);
      }, remaining);
    }
  };

  throttled.cancel = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
    pending = null;
  };

  throttled.flush = (): void => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (pending) invoke(pending);
  };

  return throttled;
};

export const debounce = <A extends unknown[]>(
  fn: (...args: A) => void,
  waitMs: number,
): ((...args: A) => void) & { cancel: () => void } => {
  let timer: ReturnType<typeof setTimeout> | null = null;

  const debounced = (...args: A): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...args);
    }, waitMs);
  };

  debounced.cancel = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
  };

  return debounced;
};

/**
 * Exponential backoff with full jitter.
 *
 * Jitter is not decoration: without it, every client dropped by a server
 * restart reconnects on the same schedule and stampedes the socket the
 * moment it comes back.
 */
export const backoffDelay = (
  attempt: number,
  baseMs: number,
  maxMs: number,
): number => {
  const exponential = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt - 1));
  return Math.round(exponential / 2 + Math.random() * (exponential / 2));
};

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Monotonic-ish id for idempotency keys and request correlation. */
let counter = 0;
export const uniqueId = (prefix = 'id'): string => {
  counter = (counter + 1) % Number.MAX_SAFE_INTEGER;
  return `${prefix}_${Date.now().toString(36)}_${counter.toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 8)}`;
};
