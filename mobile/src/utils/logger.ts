import { ENV, type LogLevel } from '@/constants/env';

/**
 * Level-gated logger.
 *
 * Release builds default to `warn`, so the tick-rate debug lines cost
 * nothing in production — the level check happens before any string is
 * built, which matters when a logger sits near a 100/sec code path.
 */
const ORDER: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
};

const threshold = ORDER[ENV.logLevel];

const enabled = (level: LogLevel): boolean => ORDER[level] >= threshold;

export const logger = {
  debug: (message: string, ...args: unknown[]): void => {
    if (enabled('debug')) console.log(message, ...args);
  },
  info: (message: string, ...args: unknown[]): void => {
    if (enabled('info')) console.info(message, ...args);
  },
  warn: (message: string, ...args: unknown[]): void => {
    if (enabled('warn')) console.warn(message, ...args);
  },
  error: (message: string, ...args: unknown[]): void => {
    if (enabled('error')) console.error(message, ...args);
  },
  /** Per-tick tracing. Compiled out of release builds by the __DEV__ guard. */
  tick: (message: string, ...args: unknown[]): void => {
    if (ENV.isDev && enabled('debug')) console.log(message, ...args);
  },
};
