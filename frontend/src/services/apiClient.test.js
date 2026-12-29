import { afterEach, describe, expect, it, vi } from 'vitest';

const firebaseMocks = vi.hoisted(() => ({
  getAppCheckToken: vi.fn(),
}));

vi.mock('../firebase/firebase', () => ({
  getAppCheckToken: firebaseMocks.getAppCheckToken,
}));

import {
  apiRequest,
  getApiBaseUrl,
  registerUnauthorizedHandler,
} from './apiClient';

describe('apiClient 401 session & App Check handling (Phase 5H / Final Remediation)', () => {
  afterEach(() => {
    registerUnauthorizedHandler(null);
    firebaseMocks.getAppCheckToken.mockReset();
    firebaseMocks.getAppCheckToken.mockResolvedValue(null);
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

  it('attaches X-Firebase-AppCheck, retries once with forceRefresh on app_check_invalid, and never signs out on App Check errors', async () => {
    const onUnauthorized = vi.fn();
    registerUnauthorizedHandler(onUnauthorized);
    firebaseMocks.getAppCheckToken
      .mockResolvedValueOnce('stale-ac-tok')
      .mockResolvedValueOnce('fresh-ac-tok');

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: { code: 'app_check_invalid', message: 'Expired App Check' },
          }),
          { status: 401, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ consents: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );

    const user = {
      uid: 'pat-ac',
      getIdToken: vi.fn().mockResolvedValue('tok-ok'),
    };
    const res = await apiRequest(user, '/consents/patient');
    expect(res).toEqual({ consents: [] });
    expect(firebaseMocks.getAppCheckToken).toHaveBeenNthCalledWith(1, {
      forceRefresh: false,
    });
    expect(firebaseMocks.getAppCheckToken).toHaveBeenNthCalledWith(2, {
      forceRefresh: true,
    });
    expect(fetchSpy.mock.calls[0][1].headers['X-Firebase-AppCheck']).toBe(
      'stale-ac-tok',
    );
    expect(fetchSpy.mock.calls[1][1].headers['X-Firebase-AppCheck']).toBe(
      'fresh-ac-tok',
    );
    expect(onUnauthorized).not.toHaveBeenCalled();

    // Missing App Check (401 app_check_required) and unavailable (503) must NOT trigger sign-out.
    firebaseMocks.getAppCheckToken.mockResolvedValueOnce(null);
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: { code: 'app_check_required', message: 'App Check required' },
        }),
        { status: 401, headers: { 'content-type': 'application/json' } },
      ),
    );
    await expect(apiRequest(user, '/consents/patient')).rejects.toMatchObject({
      status: 401,
      code: 'app_check_required',
    });

    firebaseMocks.getAppCheckToken.mockRejectedValueOnce(
      Object.assign(new Error('App Check failed'), {
        code: 'app_check_token_failed',
        status: 401,
      }),
    );
    await expect(apiRequest(user, '/consents/patient')).rejects.toMatchObject({
      code: 'app_check_token_failed',
    });
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('invokes unauthorized handler on auth/id-token-revoked from getIdToken', async () => {
    const onUnauthorized = vi.fn();
    registerUnauthorizedHandler(onUnauthorized);
    const user = {
      uid: 'pat-rev',
      getIdToken: vi.fn().mockRejectedValue({ code: 'auth/id-token-revoked' }),
    };
    await expect(apiRequest(user, '/consents/patient')).rejects.toMatchObject({
      code: 'auth/id-token-revoked',
    });
    expect(onUnauthorized).toHaveBeenCalledWith({
      uid: 'pat-rev',
      status: 401,
      code: 'auth/id-token-revoked',
    });
  });

  it('L-4: does not fall back to local Functions emulator URL when VITE_USE_FIREBASE_EMULATORS=false', () => {
    vi.stubEnv('VITE_API_BASE_URL', '');
    vi.stubEnv('VITE_USE_FIREBASE_EMULATORS', 'false');
    try {
      expect(getApiBaseUrl()).toBe('');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('P7-2C: uses asia-south1 in local dev Functions emulator fallback when emulators are enabled', () => {
    vi.stubEnv('VITE_API_BASE_URL', '');
    vi.stubEnv('VITE_USE_FIREBASE_EMULATORS', 'true');
    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'lifecare-b546d');
    try {
      expect(getApiBaseUrl()).toBe(
        'http://127.0.0.1:5001/lifecare-b546d/asia-south1/api',
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
