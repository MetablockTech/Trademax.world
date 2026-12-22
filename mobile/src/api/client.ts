import axios, {
  type AxiosError,
  type AxiosInstance,
  type AxiosRequestConfig,
  type InternalAxiosRequestConfig,
} from 'axios';

import { ENDPOINTS, ENV } from '@/constants/env';
import { getDeviceId } from '@/services/deviceId';
import { notifyPasswordChangeRequired } from '@/services/passwordGate';
import { secureStorage } from '@/services/secureStorage';
import type { ApiEnvelope } from '@/types/api';
import type { RefreshResponse } from '@/types/auth';
import { normaliseError } from '@/utils/errors';
import { logger } from '@/utils/logger';
import { uniqueId } from '@/utils/scheduling';

/**
 * The single HTTP client.
 *
 * Responsibilities kept here so no screen has to think about them:
 *   - attach the bearer token
 *   - unwrap the `{ success, data }` envelope
 *   - refresh an expired access token ONCE and replay the queued requests
 *   - hand every failure to the normaliser before it can reach the UI
 */

type RetriableConfig = InternalAxiosRequestConfig & { _retried?: boolean };

/** Called when refresh fails terminally — wired to the auth store at startup. */
type SessionExpiredHandler = () => void;

let onSessionExpired: SessionExpiredHandler = () => undefined;

export const setSessionExpiredHandler = (handler: SessionExpiredHandler): void => {
  onSessionExpired = handler;
};

/** The server's error code in a failure body (`{ error: { code } }` or flat `{ code }`). */
const serverCode = (data: unknown): string | undefined => {
  if (!data || typeof data !== 'object') return undefined;
  const body = data as { code?: unknown; error?: { code?: unknown } };
  const code = body.error && typeof body.error === 'object' ? body.error.code : body.code;
  return typeof code === 'string' ? code : undefined;
};

export const http: AxiosInstance = axios.create({
  baseURL: ENV.apiBaseUrl,
  timeout: ENV.apiTimeoutMs,
  headers: { 'Content-Type': 'application/json' },
});

http.interceptors.request.use(async (config: InternalAxiosRequestConfig) => {
  const token = await secureStorage.getAccessToken();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  // Same-device rule (Admin → Trading Rules): the server notes which install
  // each order came from.
  const deviceId = await getDeviceId();
  if (deviceId) config.headers['X-Device-Id'] = deviceId;
  if (ENV.isDev) {
    config.headers['X-Request-Id'] = uniqueId('req');
    logger.debug(`[http] ${config.method?.toUpperCase()} ${config.url}`);
  }
  return config;
});

// ── Single-flight refresh ────────────────────────────────────────────
// Ten screens can 401 within the same frame after a token expires. Without
// this gate each would fire its own refresh, and a backend that rotates
// refresh tokens would invalidate the other nine — logging the trader out
// mid-session. One refresh runs; everyone else waits on the same promise.
let refreshPromise: Promise<string | null> | null = null;

const performRefresh = async (): Promise<string | null> => {
  const tokens = await secureStorage.getTokens();
  if (!tokens?.refreshToken) return null;

  try {
    // A bare axios call, not `http` — using the instrumented instance here
    // would recurse straight back into this interceptor on a 401.
    const response = await axios.post<ApiEnvelope<RefreshResponse>>(
      `${ENV.apiBaseUrl}${ENDPOINTS.refresh}`,
      { refreshToken: tokens.refreshToken },
      { timeout: ENV.apiTimeoutMs, headers: { 'Content-Type': 'application/json' } },
    );

    const data = response.data?.data;
    if (!data?.accessToken) return null;

    if (data.refreshToken) {
      await secureStorage.saveTokens({
        accessToken: data.accessToken,
        refreshToken: data.refreshToken,
      });
    } else {
      await secureStorage.saveAccessToken(data.accessToken);
    }
    logger.info('[http] access token refreshed');
    return data.accessToken;
  } catch (error) {
    logger.warn('[http] token refresh failed', error);
    return null;
  }
};

const refreshAccessToken = (): Promise<string | null> => {
  if (!refreshPromise) {
    refreshPromise = performRefresh().finally(() => {
      refreshPromise = null;
    });
  }
  return refreshPromise;
};

http.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const config = error.config as RetriableConfig | undefined;
    const status = error.response?.status;

    const isRefreshCall = config?.url?.includes(ENDPOINTS.refresh);

    // The password was issued by the desk and must be replaced first: the
    // auth store puts the app on "Set a new password" (services/passwordGate).
    if (status === 403 && serverCode(error.response?.data) === 'PASSWORD_CHANGE_REQUIRED') {
      notifyPasswordChangeRequired();
    }

    if (status === 401 && config && !config._retried && !isRefreshCall) {
      config._retried = true;
      const token = await refreshAccessToken();
      if (token) {
        config.headers.Authorization = `Bearer ${token}`;
        return http.request(config);
      }
      // Refresh is genuinely dead — clear the vault and let the app route
      // to sign-in. Trading state is NOT cleared here; the positions view
      // keeps showing its last confirmed snapshot (§12).
      await secureStorage.clear();
      onSessionExpired();
    }

    return Promise.reject(error);
  },
);

/** Substitutes `:param` placeholders in a configured endpoint path. */
export const buildPath = (template: string, params: Record<string, string>): string =>
  Object.entries(params).reduce(
    (path, [key, value]) => path.replace(`:${key}`, encodeURIComponent(value)),
    template,
  );

/**
 * Unwraps `{ success, data }` and normalises anything that goes wrong.
 * Every API module goes through this, so a caller only ever sees the
 * payload or a `NormalisedError`.
 */
export const request = async <T>(
  config: AxiosRequestConfig,
  context: string,
): Promise<T> => {
  try {
    const response = await http.request<ApiEnvelope<T> | T>(config);
    const body = response.data as ApiEnvelope<T> | T;
    if (body && typeof body === 'object' && 'success' in body && 'data' in body) {
      return (body as ApiEnvelope<T>).data;
    }
    // Tolerates an endpoint that returns a bare payload without the envelope.
    return body as T;
  } catch (error) {
    throw normaliseError(error, context);
  }
};

export const get = <T>(url: string, config: AxiosRequestConfig = {}, context = 'get'): Promise<T> =>
  request<T>({ ...config, method: 'GET', url }, context);

export const post = <T>(
  url: string,
  data?: unknown,
  config: AxiosRequestConfig = {},
  context = 'post',
): Promise<T> => request<T>({ ...config, method: 'POST', url, data }, context);

export const put = <T>(
  url: string,
  data?: unknown,
  config: AxiosRequestConfig = {},
  context = 'put',
): Promise<T> => request<T>({ ...config, method: 'PUT', url, data }, context);

export const patch = <T>(
  url: string,
  data?: unknown,
  config: AxiosRequestConfig = {},
  context = 'patch',
): Promise<T> => request<T>({ ...config, method: 'PATCH', url, data }, context);

export const del = <T>(
  url: string,
  config: AxiosRequestConfig = {},
  context = 'delete',
): Promise<T> => request<T>({ ...config, method: 'DELETE', url }, context);
