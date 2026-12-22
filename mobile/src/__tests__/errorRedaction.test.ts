import { AxiosError, AxiosHeaders } from 'axios';

import { normaliseError } from '@/utils/errors';

/**
 * Credentials must never reach a log line.
 *
 * `AxiosError.toJSON()` returns the whole request `config` — headers AND body.
 * normaliseError puts that straight into `debug`, and then logs `debug`. On
 * React Native that lands in logcat, which other tooling on the device can
 * read. Two secrets were going out with it on every timeout or network
 * failure: the signed-in user's `Authorization: Bearer …`, and — on a broker
 * connect — the MT master trading password sitting in `config.data`.
 *
 * the since-removed broker.api.ts thought it was protected: it passed `redact: [...]` to the
 * request helper. Axios has no such option, so the key was silently dropped
 * and nothing was redacted. That is exactly why this is pinned at the
 * normaliseError layer, where every request in the app passes through, rather
 * than per call site.
 */

const BEARER = 'Bearer eyJhbGciOiJIUzI1NiJ9.SUPER_SECRET_SESSION_TOKEN';
const MT_PASSWORD = 'Master-Trading-Pw-9931';

const axiosFailure = (code: string): AxiosError => {
  const err = new AxiosError('Request failed', code);
  err.config = {
    url: '/api/broker/connections',
    method: 'post',
    headers: new AxiosHeaders({
      Authorization: BEARER,
      Cookie: 'session=abc123',
      'Content-Type': 'application/json',
    }),
    data: JSON.stringify({
      broker: 'EXNESS',
      credentials: { login: '61234567', password: MT_PASSWORD, server: 'Exness-MT5Real11' },
    }),
  } as AxiosError['config'];
  return err;
};

/** Every string anywhere inside the debug payload, however deeply nested. */
const flatten = (value: unknown): string => JSON.stringify(value ?? '');

describe('normaliseError — nothing secret reaches debug', () => {
  for (const [name, code] of [
    ['a timeout', 'ECONNABORTED'],
    ['a network failure', 'ERR_NETWORK'],
  ] as const) {
    describe(name, () => {
      it('does not carry the MT password', () => {
        const dump = flatten(normaliseError(axiosFailure(code), 'broker.connect').debug);
        expect(dump).not.toContain(MT_PASSWORD);
      });

      it('does not carry the session bearer token', () => {
        const dump = flatten(normaliseError(axiosFailure(code), 'broker.connect').debug);
        expect(dump).not.toContain('SUPER_SECRET_SESSION_TOKEN');
        expect(dump).not.toContain(BEARER);
      });

      it('does not carry the session cookie', () => {
        const dump = flatten(normaliseError(axiosFailure(code), 'broker.connect').debug);
        expect(dump).not.toContain('session=abc123');
      });

      it('still says enough to diagnose the failure', () => {
        // Redaction that removes the evidence makes people turn it off. The
        // url, the method and the fact that a body was present all survive.
        const dump = flatten(normaliseError(axiosFailure(code), 'broker.connect').debug);
        expect(dump).toContain('/api/broker/connections');
        expect(dump).toContain('[redacted]');
        expect(dump.toLowerCase()).toContain('content-type');
      });
    });
  }

  it('keeps the non-secret headers readable', () => {
    const debug = normaliseError(axiosFailure('ECONNABORTED'), 'broker.connect').debug as {
      config?: { headers?: Record<string, unknown> };
    };
    const headers = debug?.config?.headers ?? {};
    expect(headers['Content-Type']).toBe('application/json');
    expect(headers.Authorization).toBe('[redacted]');
  });

  it('survives an axios error with no config at all', () => {
    // A failure raised before the request was built has no config; the
    // redactor must not throw on the path that reports other failures.
    const bare = new AxiosError('boom', 'ERR_NETWORK');
    expect(() => normaliseError(bare, 'x')).not.toThrow();
  });

  it('leaves a server-answered error alone — it carries no request config', () => {
    // A 4xx/5xx takes the other branch, where `debug` is the RESPONSE body.
    // Nothing secret is in it, and blanket-redacting it would throw away the
    // broker's own rejection reason.
    const err = new AxiosError('Rejected', 'ERR_BAD_REQUEST');
    err.response = {
      status: 400,
      data: { error: { message: 'MT login is required.', code: 'VALIDATION_ERROR' } },
    } as AxiosError['response'];
    const out = normaliseError(err, 'broker.connect');
    expect(flatten(out.debug)).toContain('MT login is required.');
  });
});
