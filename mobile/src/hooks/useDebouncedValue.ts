import { useEffect, useRef, useState } from 'react';

/**
 * Debounces a value. Used for the instrument search box so a four-letter
 * symbol costs one request rather than four.
 */
export const useDebouncedValue = <T,>(value: T, delayMs = 300): T => {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
};

/**
 * An AbortController that cancels the previous request whenever the key
 * changes, so a slow earlier search cannot land after a newer one and
 * overwrite its results.
 */
export const useAbortableEffect = (
  effect: (signal: AbortSignal) => void | Promise<void>,
  deps: React.DependencyList,
): void => {
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;

    void effect(controller.signal);

    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
};

/** Latest value in a ref, for use inside callbacks that must not re-create. */
export const useLatest = <T,>(value: T): React.MutableRefObject<T> => {
  const ref = useRef(value);
  ref.current = value;
  return ref;
};

/** True only after the first render — guards "on change, not on mount". */
export const useIsMounted = (): React.MutableRefObject<boolean> => {
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return mounted;
};
