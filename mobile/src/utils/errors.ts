import axios, { type AxiosError } from 'axios';

import { ENV } from '@/constants/env';
import type { ApiErrorBody, ApiErrorKind, NormalisedError } from '@/types/api';

import { logger } from './logger';

/**
 * Turns anything thrown anywhere into something a trader can act on (§24).
 *
 * The strings below are the ONLY error text the UI renders. "AxiosError",
 * "Network Error" and bare status codes stop here and go to the log
 * instead — a trader seeing "500" learns nothing and trusts the app less.
 */
const FALLBACK_MESSAGES: Record<ApiErrorKind, string> = {
  network: 'No connection. Check your internet and try again.',
  timeout: 'The server took too long to respond. Please try again.',
  unauthorized: 'Your session has expired. Please sign in again.',
  forbidden: "You don't have permission to do that.",
  not_found: 'That item is no longer available.',
  validation: 'Please check the details and try again.',
  rejected: 'The request was declined. Please review and try again.',
  server: 'Something went wrong on our side. Please try again shortly.',
  cancelled: 'Request cancelled.',
  unknown: 'Something went wrong. Please try again.',
};

const RETRYABLE: ReadonlySet<ApiErrorKind> = new Set<ApiErrorKind>([
  'network',
  'timeout',
  'server',
]);

const kindForStatus = (status: number): ApiErrorKind => {
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 409 || status === 422) return 'rejected';
  if (status >= 400 && status < 500) return 'validation';
  if (status >= 500) return 'server';
  return 'unknown';
};

/**
 * Backend messages are surfaced when they are written for a human. A
 * message that looks like a stack trace, a Mongo error or a bare code is
 * suppressed in favour of the neutral fallback.
 */
const isPresentable = (message: unknown): message is string => {
  // The `typeof` check is the load-bearing one. This took `message: string` on
  // trust, so when an object arrived both guards below waved it through —
  // `obj.length > 180` is `undefined > 180`, which is false, and the regex
  // tests "[object Object]", which matches nothing. The object became the
  // message and React refused to render it. Anything that is not a string is
  // not presentable, whatever else it looks like.
  if (typeof message !== 'string') return false;
  if (!message || message.length > 180) return false;
  const technical = /(\bE1\d{4}\b|stack|TypeError|ReferenceError|ECONN|ENOTFOUND|at\s+\w+\.|node_modules|Cast to |ValidationError:)/i;
  return !technical.test(message);
};

/**
 * Pull the human message and the machine code out of a failure body.
 *
 * This backend nests them (`{ error: { message, code } }`); older responses
 * put them flat (`{ message, code }`). Reading both here means one place knows
 * the wire shape, instead of every call site guessing — and the `code` is
 * found at all, which the flat-only read silently missed, so every
 * `code`-driven branch in the app was dead against this backend.
 */
const readServerError = (body: ApiErrorBody | undefined): { message: string; code?: string } => {
  const nested = body?.error;
  if (nested && typeof nested === 'object') {
    return {
      message: typeof nested.message === 'string' ? nested.message : '',
      ...(typeof nested.code === 'string' ? { code: nested.code } : {}),
    };
  }
  const flat = body?.message ?? (typeof nested === 'string' ? nested : '');
  return {
    message: typeof flat === 'string' ? flat : '',
    ...(typeof body?.code === 'string' ? { code: body.code } : {}),
  };
};

/**
 * Axios's own `toJSON()` for logging, with the secrets taken out.
 *
 * It returns the whole `config`, and `config` carries the request headers and
 * the request body. On this app that means every timeout or network failure was
 * logging the signed-in user's `Authorization: Bearer …` token — and, on a
 * broker connect, the MT master trading password sitting in `config.data`.
 * React Native writes console output to logcat, which other tooling can read.
 *
 * Redaction belongs HERE rather than at each call site: a per-request "redact"
 * option only protects the callers who remember it, and the one place that
 * tried (the since-removed broker.api.ts) passed a key axios does not have, so
 * it protected nothing at all.
 *
 * The shape is preserved — the fields are replaced, not deleted — so a log line
 * still shows that a header or a body was present, which is what makes a
 * failure diagnosable.
 */
const SENSITIVE_HEADERS = ['authorization', 'cookie', 'set-cookie', 'x-api-key', 'proxy-authorization'];

const safeAxiosDebug = (error: AxiosError): unknown => {
  const raw = error.toJSON?.();
  if (!raw || typeof raw !== 'object') return error.message;

  const json = { ...(raw as Record<string, unknown>) };
  const config = json.config;
  if (config && typeof config === 'object') {
    const next: Record<string, unknown> = { ...(config as Record<string, unknown>) };

    const headers = next.headers;
    if (headers && typeof headers === 'object') {
      const safeHeaders: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
        safeHeaders[key] = SENSITIVE_HEADERS.includes(key.toLowerCase()) ? '[redacted]' : value;
      }
      next.headers = safeHeaders;
    }

    // The request body is redacted WHOLESALE. It is the only honest rule:
    // which key holds a secret is decided by the endpoint, not by this file,
    // and a connect body nests the password inside `credentials`.
    if ('data' in next && next.data !== undefined) next.data = '[redacted]';

    json.config = next;
  }
  return json;
};

export const normaliseError = (error: unknown, context?: string): NormalisedError => {
  let normalised: NormalisedError;

  if (axios.isCancel(error)) {
    normalised = {
      kind: 'cancelled',
      message: FALLBACK_MESSAGES.cancelled,
      retryable: false,
      debug: error,
    };
  } else if (axios.isAxiosError(error)) {
    const status = error.response?.status;
    const body = error.response?.data as ApiErrorBody | undefined;

    if (error.code === 'ECONNABORTED') {
      normalised = {
        kind: 'timeout',
        message: FALLBACK_MESSAGES.timeout,
        retryable: true,
        debug: safeAxiosDebug(error),
      };
    } else if (!error.response) {
      normalised = {
        kind: 'network',
        message: FALLBACK_MESSAGES.network,
        retryable: true,
        debug: safeAxiosDebug(error),
      };
    } else {
      const kind = kindForStatus(status ?? 0);
      const server = readServerError(body);
      normalised = {
        kind,
        message: isPresentable(server.message) ? server.message : FALLBACK_MESSAGES[kind],
        ...(server.code ? { code: server.code } : {}),
        ...(status !== undefined ? { status } : {}),
        retryable: RETRYABLE.has(kind),
        debug: body ?? error.message,
      };
    }
  } else if (error instanceof Error) {
    normalised = {
      kind: 'unknown',
      message: isPresentable(error.message) ? error.message : FALLBACK_MESSAGES.unknown,
      retryable: false,
      debug: error.stack ?? error.message,
    };
  } else {
    normalised = {
      kind: 'unknown',
      message: FALLBACK_MESSAGES.unknown,
      retryable: false,
      debug: error,
    };
  }

  // Full technical detail goes to the log, never to the screen.
  logger.error(`[${context ?? 'app'}] ${normalised.kind}: ${normalised.message}`, normalised.debug);
  return normalised;
};

/** Context-specific wording for the highest-stakes action in the app. */
export const orderErrorMessage = (error: NormalisedError): string => {
  switch (error.kind) {
    case 'network':
    case 'timeout':
      return 'Unable to place order. Please check your connection and try again.';
    case 'unauthorized':
      return 'Your session has expired. Sign in again to trade.';
    default:
      return error.message;
  }
};

export class AppError extends Error {
  readonly kind: ApiErrorKind;
  readonly code: string | undefined;

  constructor(message: string, kind: ApiErrorKind = 'unknown', code?: string) {
    super(message);
    this.name = 'AppError';
    this.kind = kind;
    this.code = code;
  }
}

export const isNormalisedError = (value: unknown): value is NormalisedError =>
  typeof value === 'object' &&
  value !== null &&
  'kind' in value &&
  'message' in value &&
  'retryable' in value;

/** Dev builds get the raw detail appended so a bug report is actionable. */
export const debugSuffix = (error: NormalisedError): string =>
  ENV.isDev && error.status ? ` (${error.status})` : '';
