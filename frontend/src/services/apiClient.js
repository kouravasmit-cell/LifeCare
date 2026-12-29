import { getAppCheckToken } from '../firebase/firebase';

const INVALID_TOKEN_ERROR_CODES = new Set([
  'auth/invalid-refresh-token',
  'auth/user-token-expired',
  'auth/id-token-revoked',
  'auth/user-not-found',
  'auth/user-disabled',
]);

const APP_CHECK_ERROR_CODES = new Set([
  'app_check_required',
  'app_check_invalid',
  'app_check_unavailable',
  'app_check_token_failed',
]);

let unauthorizedHandler = null;

export function registerUnauthorizedHandler(handler) {
  unauthorizedHandler = typeof handler === 'function' ? handler : null;
  return () => {
    if (unauthorizedHandler === handler) {
      unauthorizedHandler = null;
    }
  };
}

function notifyUnauthorized(uid, code) {
  if (typeof unauthorizedHandler === 'function') {
    unauthorizedHandler({ uid, status: 401, code });
  }
}

export function getApiBaseUrl() {
  const configured = import.meta.env.VITE_API_BASE_URL;
  if (typeof configured === 'string' && configured.trim().length > 0) {
    return configured.trim().replace(/\/+$/, '');
  }

  // Local Functions emulator fallback is strictly dev-only and disabled when
  // VITE_USE_FIREBASE_EMULATORS=false so production bundles never contain
  // loopback emulator endpoints and remote dev never silently hits localhost.
  if (
    import.meta.env.DEV &&
    import.meta.env.VITE_USE_FIREBASE_EMULATORS !== 'false'
  ) {
    const devProjectId = (
      import.meta.env.VITE_FIREBASE_PROJECT_ID || 'lifecare-b546d'
    ).trim();
    return `http://127.0.0.1:5001/${encodeURIComponent(devProjectId)}/asia-south1/api`;
  }

  return '';
}

export async function apiRequest(
  user,
  path,
  { method = 'GET', body, _retriedAppCheck = false } = {},
) {
  if (!user || typeof user.getIdToken !== 'function') {
    const error = new Error('Authentication is required.');
    error.code = 'unauthenticated';
    error.status = 401;
    throw error;
  }

  const baseUrl = getApiBaseUrl();
  if (!baseUrl) {
    const error = new Error(
      'The LifeCare secure backend API is not configured in this environment.',
    );
    error.code = 'api_unconfigured';
    error.status = 503;
    throw error;
  }

  const requestUid = user.uid || null;
  let idToken;
  try {
    idToken = await user.getIdToken();
  } catch (tokenError) {
    if (INVALID_TOKEN_ERROR_CODES.has(tokenError?.code)) {
      notifyUnauthorized(requestUid, tokenError.code);
    }
    throw tokenError;
  }

  let appCheckToken = null;
  if (typeof getAppCheckToken === 'function') {
    // Throw cleanly without signing out the user if App Check token retrieval fails.
    appCheckToken = await getAppCheckToken({
      forceRefresh: _retriedAppCheck,
    });
  }

  const headers = {
    Authorization: `Bearer ${idToken}`,
  };

  if (appCheckToken) {
    headers['X-Firebase-AppCheck'] = appCheckToken;
  }

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  let payload;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const code = payload?.error?.code || 'request_failed';

    // Retry once with a force-refreshed App Check token if the previous one
    // expired or rotated mid-session.
    if (
      response.status === 401 &&
      code === 'app_check_invalid' &&
      !_retriedAppCheck &&
      appCheckToken
    ) {
      return apiRequest(user, path, {
        method,
        body,
        _retriedAppCheck: true,
      });
    }

    const error = new Error(
      payload?.error?.message || 'Unable to complete the request. Please try again.',
    );
    error.status = response.status;
    error.code = code;
    error.correlationId = payload?.error?.correlationId || null;

    // Never sign out a valid Auth session because of an App Check failure.
    if (response.status === 401 && !APP_CHECK_ERROR_CODES.has(code)) {
      notifyUnauthorized(requestUid, code);
    }
    throw error;
  }

  return payload;
}
