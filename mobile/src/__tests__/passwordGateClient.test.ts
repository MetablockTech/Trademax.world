jest.mock('@/services/secureStorage', () => ({
  secureStorage: {
    getAccessToken: jest.fn(async () => 'access'),
    getTokens: jest.fn(async () => ({ accessToken: 'access', refreshToken: 'refresh' })),
    saveTokens: jest.fn(async () => undefined),
    saveAccessToken: jest.fn(async () => undefined),
    clear: jest.fn(async () => undefined),
  },
}));
jest.mock('@/services/deviceId', () => ({ getDeviceId: jest.fn(async () => null) }));

/* eslint-disable import/first */
import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';

import { get, http } from '@/api/client';
import { onPasswordChangeRequired } from '@/services/passwordGate';
/* eslint-enable import/first */

/**
 * The HTTP layer is where a 403 PASSWORD_CHANGE_REQUIRED is first seen: it
 * must raise the password gate (whatever screen made the call) and still
 * fail the call with the server's code. Other 403s raise nothing.
 */

const answer = (status: number, body: unknown) =>
  (config: InternalAxiosRequestConfig): Promise<AxiosResponse> => {
    const response = { status, statusText: String(status), data: body, headers: {}, config } as AxiosResponse;
    return Promise.reject(new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, null, response));
  };

describe('HTTP client → password gate', () => {
  const original = http.defaults.adapter;
  let raised = 0;
  let off: () => void = () => undefined;

  beforeEach(() => {
    raised = 0;
    off = onPasswordChangeRequired(() => { raised += 1; });
  });
  afterEach(() => {
    off();
    http.defaults.adapter = original;
  });

  it('a 403 PASSWORD_CHANGE_REQUIRED raises the gate and the call fails with that code', async () => {
    http.defaults.adapter = answer(403, { success: false, error: { code: 'PASSWORD_CHANGE_REQUIRED', message: 'Set a new password to continue.' } });
    await expect(get('/api/accounts')).rejects.toMatchObject({ code: 'PASSWORD_CHANGE_REQUIRED', status: 403 });
    expect(raised).toBe(1);
  });

  it('any other 403 raises nothing', async () => {
    http.defaults.adapter = answer(403, { success: false, error: { code: 'PERMISSION_DENIED', message: 'No access' } });
    await expect(get('/api/hierarchy/users')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(raised).toBe(0);
  });
});
