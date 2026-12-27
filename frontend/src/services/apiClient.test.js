import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  apiRequest,
  registerUnauthorizedHandler,
} from './apiClient';

describe('apiClient 401 session handling (Phase 5H Task B)', () => {
  afterEach(() => {
    registerUnauthorizedHandler(null);
    vi.restoreAllMocks();
  });

  it('invokes unauthorized handler with originating uid on HTTP 401', async () => {
    const onUnauthorized = vi.fn();
    registerUnauthorizedHandler(onUnauthorized);
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: { code: 'unauthenticated', message: 'Revoked token' },
        }),
        { status: 401, headers: { 'content-type': 'application/json' } },
      ),
    );

    const user = {
      uid: 'pat-401',
      getIdToken: vi.fn().mockResolvedValue('tok-revoked'),
    };
    await expect(apiRequest(user, '/consents/patient')).rejects.toMatchObject({
      status: 401,
      code: 'unauthenticated',
    });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(onUnauthorized).toHaveBeenCalledWith({
      uid: 'pat-401',
      status: 401,
      code: 'unauthenticated',
    });
  });

  it('does NOT invoke unauthorized handler on ordinary HTTP 403 or 500 errors', async () => {
    const onUnauthorized = vi.fn();
    registerUnauthorizedHandler(onUnauthorized);
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: { code: 'forbidden', message: 'Access denied' },
          }),
          { status: 403, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: { code: 'internal_error', message: 'Server error' },
          }),
          { status: 500, headers: { 'content-type': 'application/json' } },
        ),
      );

    const user = {
      uid: 'pat-403',
      getIdToken: vi.fn().mockResolvedValue('tok-ok'),
    };
    await expect(apiRequest(user, '/admin/audit-logs')).rejects.toMatchObject({
      status: 403,
    });
    await expect(apiRequest(user, '/consents/patient')).rejects.toMatchObject({
      status: 500,
    });
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('invokes unauthorized handler when getIdToken throws an invalid-session auth error', async () => {
    const onUnauthorized = vi.fn();
    registerUnauthorizedHandler(onUnauthorized);

    const user = {
      uid: 'doc-expired',
      getIdToken: vi.fn().mockRejectedValue({ code: 'auth/user-token-expired' }),
    };
    await expect(apiRequest(user, '/doctor/patients')).rejects.toMatchObject({
      code: 'auth/user-token-expired',
    });
    expect(onUnauthorized).toHaveBeenCalledWith({
      uid: 'doc-expired',
      status: 401,
      code: 'auth/user-token-expired',
    });
  });

  it('unsubscribes cleanly when cleanup function runs', async () => {
    const onUnauthorized = vi.fn();
    const unsub = registerUnauthorizedHandler(onUnauthorized);
    unsub();
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({ error: { code: 'unauthenticated', message: 'No' } }),
        { status: 401, headers: { 'content-type': 'application/json' } },
      ),
    );
    const user = {
      uid: 'pat-x',
      getIdToken: vi.fn().mockResolvedValue('tok'),
    };
    await expect(apiRequest(user, '/consents/patient')).rejects.toMatchObject({
      status: 401,
    });
    expect(onUnauthorized).not.toHaveBeenCalled();
  });
});
