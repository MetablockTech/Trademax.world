import { AxiosError, AxiosHeaders } from 'axios';

import { normaliseError } from '@/utils/errors';

/**
 * Regression tests for the failure-body contract.
 *
 * These exist because the bug they guard against reached a user's screen. The
 * backend nests its failure as `{ error: { message, code } }`; the app's type
 * declared `error?: string`, so the object was read as the message, sailed
 * through a guard that tested `obj.length > 180`, and was handed to React —
 * which refused it with "Objects are not valid as a React child (found: object
 * with keys {message, code})".
 *
 * TypeScript could not catch it: the type asserted a shape the server never
 * sent. So the wire shape is pinned here, against real response bodies,
 * instead of trusted to a declaration.
 */
const axiosErrorWith = (status: number, data: unknown): AxiosError => {
  const config = { headers: new AxiosHeaders() };
  const error = new AxiosError('Request failed', 'ERR_BAD_REQUEST', config as never, null, {
    status,
    statusText: '',
    headers: {},
    config: config as never,
    data,
  } as never);
  return error;
};

describe('normaliseError — failure body shapes', () => {
  it('reads the nested shape this backend actually sends', () => {
    const e = normaliseError(
      axiosErrorWith(400, {
        success: false,
        error: { message: 'Insufficient free balance.', code: 'INSUFFICIENT_MARGIN' },
      }),
    );

    expect(e.message).toBe('Insufficient free balance.');
    // The code drives branching elsewhere in the app. Reading it only from the
    // flat position meant it was always undefined against this backend, so
    // every code-driven branch was quietly dead.
    expect(e.code).toBe('INSUFFICIENT_MARGIN');
  });

  it('never lets a non-string reach the UI as a message', () => {
    // The exact body that broke: no flat `message`, and `error` is an object.
    const e = normaliseError(
      axiosErrorWith(500, { success: false, error: { message: 'x', code: 'E' } }),
    );
    expect(typeof e.message).toBe('string');

    // And the degenerate case: an object with no message at all must fall back,
    // not stringify to "[object Object]".
    const bare = normaliseError(axiosErrorWith(500, { success: false, error: {} }));
    expect(typeof bare.message).toBe('string');
    expect(bare.message).not.toContain('object Object');
  });

  it('still reads the older flat shape', () => {
    const e = normaliseError(
      axiosErrorWith(422, { success: false, message: 'Quantity must be > 0', code: 'VALIDATION' }),
    );
    expect(e.message).toBe('Quantity must be > 0');
    expect(e.code).toBe('VALIDATION');
  });

  it('still reads a plain string error', () => {
    const e = normaliseError(axiosErrorWith(404, { success: false, error: 'That order is gone.' }));
    expect(e.message).toBe('That order is gone.');
  });

  it('suppresses a technical message in favour of the neutral fallback', () => {
    const e = normaliseError(
      axiosErrorWith(500, {
        success: false,
        error: { message: 'ValidationError: Cast to ObjectId failed for value "IDEA"' },
      }),
    );
    expect(e.message).not.toContain('ObjectId');
    expect(e.kind).toBe('server');
  });
});
