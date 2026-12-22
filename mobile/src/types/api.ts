/**
 * Transport-level types.
 *
 * The backend wraps every success in `{ success: true, data }` and every
 * failure in `{ success: false, error: { message, code } }`. The API client
 * unwraps `data` so callers never see the envelope.
 */
export interface ApiEnvelope<T> {
  success: true;
  data: T;
}

/**
 * A failure body.
 *
 * `error` is what this backend actually sends: a NESTED object, not a string.
 * It was typed `error?: string` here, and that one wrong word let an object
 * flow all the way into a `<Text>` — React then refused to render it with
 * "Objects are not valid as a React child (found: object with keys
 * {message, code})". The union is wider than this backend needs so that an
 * older flat `{ message, code }` body still type-checks; what matters is that
 * `error` is no longer claimed to be a string.
 */
export interface ApiErrorBody {
  success: false;
  message?: string;
  error?: string | { message?: string; code?: string; details?: unknown };
  code?: string;
  details?: unknown;
}

/**
 * Normalised failure. Every error the app renders passes through this
 * shape, which is why no screen ever has to know what an AxiosError is.
 */
export type ApiErrorKind =
  | 'network'        // no route to host, DNS, airplane mode
  | 'timeout'
  | 'unauthorized'   // 401 after refresh already failed
  | 'forbidden'
  | 'not_found'
  | 'validation'     // 4xx the trader can fix (bad volume, bad price)
  | 'rejected'       // business rejection (margin, market closed)
  | 'server'         // 5xx
  | 'cancelled'
  | 'unknown';

export interface NormalisedError {
  kind: ApiErrorKind;
  /** Safe to show a trader. Never contains a stack, status code or SDK name. */
  message: string;
  /** Machine-readable backend code when present, e.g. INSUFFICIENT_MARGIN. */
  code?: string;
  /** HTTP status when the request reached the server. */
  status?: number;
  /** Full technical detail — logged in dev builds, never rendered. */
  debug?: unknown;
  /** True when retrying the identical request could plausibly succeed. */
  retryable: boolean;
}

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ListQuery {
  page?: number;
  limit?: number;
  from?: string;
  to?: string;
}
